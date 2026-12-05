import asyncio
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from proxy import server


class ProxyDestinationSecurityTests(unittest.TestCase):
    def test_public_https_url_is_accepted(self):
        public_dns = [(None, None, None, None, ("93.184.216.34", 443))]
        with patch.object(server.socket, "getaddrinfo", return_value=public_dns):
            self.assertEqual(
                server._validate_public_https_url("https://cdn.krussdomi.com/master.m3u8"),
                "https://cdn.krussdomi.com/master.m3u8",
            )

    def test_private_dns_destination_is_rejected(self):
        private_dns = [(None, None, None, None, ("10.0.0.8", 443))]
        with patch.object(server.socket, "getaddrinfo", return_value=private_dns):
            with self.assertRaisesRegex(ValueError, "non-public"):
                server._validate_public_https_url("https://cdn.krussdomi.com/master.m3u8")

    def test_mixed_public_and_private_dns_answers_are_rejected(self):
        mixed_dns = [
            (None, None, None, None, ("93.184.216.34", 443)),
            (None, None, None, None, ("192.168.1.20", 443)),
        ]
        with patch.object(server.socket, "getaddrinfo", return_value=mixed_dns):
            with self.assertRaisesRegex(ValueError, "non-public"):
                server._validate_public_https_url("https://cdn.krussdomi.com/master.m3u8")

    def test_loopback_ip_literal_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "non-public"):
            server._validate_public_https_url("https://127.0.0.1/admin")

    def test_ipv6_loopback_ip_literal_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "non-public"):
            server._validate_public_https_url("https://[::1]/admin")

    def test_embedded_credentials_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "only public HTTPS"):
            server._validate_public_https_url(
                "https://user:password@cdn.krussdomi.com/master.m3u8"
            )

    def test_non_https_and_nonstandard_ports_are_rejected(self):
        with self.assertRaises(ValueError):
            server._validate_public_https_url("http://cdn.krussdomi.com/file")
        with self.assertRaises(ValueError):
            server._validate_public_https_url("https://cdn.krussdomi.com:8443/file")

    def test_allowlist_rejects_local_hosts_and_http(self):
        self.assertFalse(server.host_allowed("https://localhost:8000/"))
        self.assertFalse(server.host_allowed("https://127.0.0.1/"))
        self.assertFalse(server.host_allowed("http://hls.krussdomi.com/master.m3u8"))
        self.assertTrue(server.host_allowed("https://hls.krussdomi.com/master.m3u8"))

    def test_redirect_to_loopback_is_blocked_before_second_request(self):
        calls = []

        class FakeResponse:
            status_code = 302
            headers = {"location": "https://127.0.0.1/admin"}

        class FakeSession:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return None

            async def get(self, url, **_kwargs):
                calls.append(url)
                return FakeResponse()

        public_dns = [(None, None, None, None, ("93.184.216.34", 443))]
        with (
            patch.object(server, "AsyncSession", FakeSession),
            patch.object(server.socket, "getaddrinfo", return_value=public_dns),
        ):
            with self.assertRaisesRegex(ValueError, "non-public"):
                asyncio.run(server._get(
                    "https://hls.krussdomi.com/master.m3u8",
                    None,
                    5.0,
                ))

        self.assertEqual(calls, ["https://hls.krussdomi.com/master.m3u8"])

    def test_generic_route_redirect_to_non_allowlisted_host_is_blocked(self):
        calls = []

        class FakeResponse:
            status_code = 302
            headers = {"location": "https://attacker.example/redirected"}

        class FakeSession:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return None

            async def get(self, url, **_kwargs):
                calls.append(url)
                return FakeResponse()

        public_dns = [(None, None, None, None, ("93.184.216.34", 443))]
        with (
            patch.object(server, "AsyncSession", FakeSession),
            patch.object(server.socket, "getaddrinfo", return_value=public_dns),
        ):
            with self.assertRaisesRegex(ValueError, "redirect host is not allowlisted"):
                asyncio.run(server._get(
                    "https://hls.krussdomi.com/master.m3u8",
                    None,
                    5.0,
                    require_allowlist=True,
                ))

        self.assertEqual(calls, ["https://hls.krussdomi.com/master.m3u8"])

    def test_untrusted_browser_origin_is_rejected(self):
        with TestClient(server.app) as client:
            response = client.get(
                "/",
                headers={"Origin": "https://attacker.invalid"},
            )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["error"], "origin not allowed")


if __name__ == "__main__":
    unittest.main()
