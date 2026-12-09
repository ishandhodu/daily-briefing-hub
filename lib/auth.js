export function readBody(req) {
  const b = req.body;
  if (typeof b === 'string') {
    try {
      const parsed = JSON.parse(b);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return b && typeof b === 'object' ? b : {};
}
