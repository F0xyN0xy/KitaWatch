import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripHtmlText } from '../src/services/htmlText.ts';

test('converts HTML line breaks and paragraph endings to readable newlines', () => {
  assert.equal(stripHtmlText('<p>First<br>Second</p><p>Third</p>'), 'First\nSecond\nThird');
});

test('removes encoded formatting tags and decodes common entities', () => {
  assert.equal(
    stripHtmlText('&lt;i&gt;Italic&lt;/i&gt; &amp; &amp;lt;b&amp;gt;bold&amp;lt;/b&amp;gt;'),
    'Italic & bold',
  );
});

test('keeps ordinary comparisons as text and removes unsafe markup', () => {
  assert.equal(stripHtmlText('Keep 1 < 3 and remove <script>bad</script>'), 'Keep 1 < 3 and remove bad');
});

test('removes nested malformed tag sequences without leaving an executable tag', () => {
  const result = stripHtmlText('<scrip<script>removed</script>t>alert(1)</script>');
  assert.equal(result, 'alert(1)');
  assert.equal(result.includes('<'), false);
});

test('handles quoted greater-than signs in tag attributes', () => {
  assert.equal(
    stripHtmlText('<span data-value="1 > 0">Visible</span>'),
    'Visible',
  );
});

test('preserves incomplete tag-like text as ordinary text', () => {
  assert.equal(stripHtmlText('A comparison 1 < 3 and an unfinished <script'), 'A comparison 1 < 3 and an unfinished <script');
});
