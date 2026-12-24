// Broadcasts spread each recipient's result. A symbol survives those copies but never crosses the JSON boundary.
const key = Symbol('office failure reason');
type Reason = 'starting' | 'needs_input' | 'image_scope' | 'card_no_image';

export function markFailure<T extends object>(failure: T, reason: Reason | undefined): T {
  if (reason) Object.assign(failure, { [key]: reason });
  return failure;
}

export function failureReason(failure: object) {
  return (failure as { [key]?: Reason })[key];
}

// MCP validates structuredContent as a string-keyed record before serializing it.
export function splitFailure(failure: Record<string, unknown>) {
  const { [key]: reason, ...body } = failure as Record<string, unknown> & { [key]?: Reason };
  return { reason, body };
}
