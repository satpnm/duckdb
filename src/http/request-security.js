export function requestUsesHttps(req) {
  // A terminating proxy forwards the original scheme. The forwarded header
  // can enable secure response behavior but cannot disable it for a TLS socket.
  return req.socket.encrypted === true || req.get('X-Forwarded-Proto')?.trim().toLowerCase() === 'https';
}
