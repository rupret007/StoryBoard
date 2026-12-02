const plainEmail = /[^\s<>"(),;:@]+@([a-z0-9.-]+)/gi;

export function maskEmail(text: string, pattern = plainEmail): string {
  return text.includes("@") ? text.replace(pattern, "•••@$1") : text;
}
