export function ok(req, res, data, status = 200) {
  return res.status(status).json({ success: true, data, meta: { requestId: req.requestId } });
}

export function fail(res, status, code, message, details) {
  return res.status(status).json({ success: false, error: { code, message, details } });
}
