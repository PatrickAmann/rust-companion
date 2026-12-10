/** Ist `url` der Rücksprung des Facepunch-Logins (gleiche Herkunft und gleicher Pfad wie `returnUrl`, mit Code)? */
export function isLoginReturn(url: string, returnUrl: string): boolean {
  try {
    const u = new URL(url);
    const r = new URL(returnUrl);
    if (u.origin !== r.origin || u.pathname !== r.pathname) return false;
    return u.searchParams.has('code') || new URLSearchParams(u.hash.slice(1)).has('code');
  } catch {
    return false;
  }
}

/** Host für die Titelzeile des Login-Fensters; leer, wenn `url` keine http(s)-Adresse ist */
export function loginHost(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.host : '';
  } catch {
    return '';
  }
}
