/** Who runs this site: the imprint and the privacy policy (as the controller) name the same person. */
export const OPERATOR_MAIL = 'deltastic@fabelhaft.io';

/** Where visitors can support the project: the footer of the official build (the privacy policy names Ko-fi). */
export const OPERATOR_SUPPORT = 'https://ko-fi.com/lucasbrandenburg';

/** The operator's address for service; the country in the language of the text around it. */
export function OperatorAddress({ country }: { country: 'Germany' | 'Deutschland' }) {
  return (
    <address>
      Lucas Brandenburg
      <br />
      c/o Autorenglück #12083
      <br />
      Albert-Einstein-Str. 47
      <br />
      02977 Hoyerswerda
      <br />
      {country}
    </address>
  );
}

export function OperatorMail() {
  return <a href={`mailto:${OPERATOR_MAIL}`}>{OPERATOR_MAIL}</a>;
}
