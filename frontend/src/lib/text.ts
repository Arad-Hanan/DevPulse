/** Reports come from strangers, and a huge one must not freeze the page. */
export const shorten = (text: string, maxLength = 50_000): string =>
  text.length > maxLength ? `${text.slice(0, maxLength)}\n… shortened` : text;
