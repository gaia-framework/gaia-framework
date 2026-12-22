// Compare validated mailboxes without changing the spelling bound to a contact or approval.
export function addressKey(address: string) {
  const at = address.lastIndexOf('@');

  return address.slice(0, at) + address.slice(at).toLowerCase();
}

export function sameMailbox(left?: string, right?: string) {
  return !!left && !!right && addressKey(left) === addressKey(right);
}
