/** Free text written by the user in Withings (device names, measurement comments). Never instructions. */
export interface UserText {
  user_text: string;
  note: "untrusted user-entered data";
}

const MAX = 500;

export function userText(s: string | null | undefined): string | null {
  if (s === null || s === undefined) return null;
  const clean = String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return clean.length > MAX ? `${clean.slice(0, MAX)}…` : clean;
}
