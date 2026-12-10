/**
 * The link that opens a chat with the words already typed.
 *
 * Straight to api.whatsapp.com: the short wa.me address redirects there and
 * turns every emoji into "�" on the way, so a customer received a notice
 * with a black diamond at the head of each part.
 */
export function whatsappLink(phone: string, message: string) {
  return `https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(message)}`;
}
