export type RemoteMcpStatus = 'off' | 'starting' | 'serving' | 'unavailable';
export type RemoteMcpConnection = { url: string; headers: Record<string, string> };
export type RemoteMcpKey = { id: string; name: string; createdAt: number; lastUsedAt?: number; connection?: RemoteMcpConnection };
export type RemoteMcpWebhookDelivery = { at: number; ok: boolean; status?: number; event: string; error?: string };
export type RemoteMcpGrokBot = { webhookUrl: string; hasToken: boolean; lastDelivery?: RemoteMcpWebhookDelivery };
export type RemoteMcpBot = { id: string; name: string; createdAt: number; status?: string; activity?: string; unread: number; lastUsedAt?: number; connection?: RemoteMcpConnection; keys?: RemoteMcpKey[]; grokBot?: RemoteMcpGrokBot };
export type RemoteMcpState = { on: boolean; status: RemoteMcpStatus; url?: string; reason?: string; fixUrl?: string; locked?: string; bots: RemoteMcpBot[] };
export const remoteMcpConfig = (connection: RemoteMcpConnection): string => JSON.stringify({ mcpServers: { 'droid-office': { type: 'http', url: connection.url, headers: connection.headers } } }, null, 2);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
export function validateGrokWebhookUrl(raw: unknown): { url: string } | { error: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'Enter the Grok Bot webhook URL' };
  const trimmed = raw.trim();
  if (trimmed.length > 2000) return { error: 'Webhook URL must be 2000 characters or fewer' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: 'Enter a valid webhook URL (https://…)' };
  }
  if (parsed.username || parsed.password) return { error: 'Keep credentials out of the webhook URL; enter the bearer token below instead' };
  const host = parsed.hostname.toLowerCase();
  return parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(host)) ? { error: 'Webhook URL must use https:// (http:// is allowed only on localhost)' } : { url: parsed.toString() };
}
