/** Something half-written, kept in this tab while the person is away signing in. */
export const keep = (key: string, value: unknown) => {
  try {
    if (value === null) sessionStorage.removeItem(`hub.${key}`);
    else sessionStorage.setItem(`hub.${key}`, JSON.stringify(value));
  } catch {
    // Storage can be off; then the text is simply not kept.
  }
};
export const take = (key: string): unknown => {
  try {
    const raw = sessionStorage.getItem(`hub.${key}`);
    sessionStorage.removeItem(`hub.${key}`);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
};
