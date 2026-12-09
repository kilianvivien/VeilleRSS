/** Forme comparable des mots-clés, commune au lecteur et au service push. */
export function foldForMatching(value) {
  return value
    .replace(/[İIı]/g, 'i')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ø/g, 'o')
    .replace(/đ/g, 'd')
    .replace(/ł/g, 'l')
}
