const PUBLIC_SERVICE_DESCRIPTION = 'Availability and response-time monitoring.';

function redactUrls(value) {
  return String(value ?? '').replace(/https?:\/\/[^\s"'<>]+/gi, 'Monitored service');
}

/**
 * Remove private monitor URLs from the public payload, including historical
 * service names and incident text created before URL redaction was introduced.
 */
export function sanitizePublicStatusPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Supabase returned an invalid status payload');
  }

  return {
    ...payload,
    services: Array.isArray(payload.services)
      ? payload.services.map((service) => ({
          ...service,
          name: redactUrls(service.name),
          description: PUBLIC_SERVICE_DESCRIPTION,
        }))
      : [],
    incidents: Array.isArray(payload.incidents)
      ? payload.incidents.map((incident) => ({
          ...incident,
          title: redactUrls(incident.title),
          description: redactUrls(incident.description),
        }))
      : payload.incidents,
  };
}

/**
 * Attach live bot metrics by private UptimeRobot monitor ID.
 * Public service descriptions deliberately contain no monitor URL.
 */
export function attachBotGatewayMetrics(payload, metrics, monitorIds = {}) {
  const idCounts = new Map();

  for (const configuredId of Object.values(monitorIds)) {
    const monitorId = String(configuredId ?? '').trim();
    if (monitorId) idCounts.set(monitorId, (idCounts.get(monitorId) || 0) + 1);
  }

  const metricsByMonitorId = new Map();
  for (const metric of metrics) {
    const monitorId = String(monitorIds[metric.key] ?? '').trim();
    if (!monitorId || idCounts.get(monitorId) !== 1) continue;
    metricsByMonitorId.set(monitorId, metric);
  }

  const current = { ...(payload.current || {}) };
  const services = Array.isArray(payload.services) ? payload.services : [];

  for (const service of services) {
    const metric = metricsByMonitorId.get(String(service.id));
    if (!metric) continue;

    current[service.id] = {
      ...(current[service.id] || {}),
      gatewayLatencyMs: metric.gatewayLatencyMs,
      gatewayReady: metric.gatewayReady,
    };
  }

  return { ...payload, current };
}
