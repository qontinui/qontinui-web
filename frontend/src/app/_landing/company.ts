/** The company behind Qontinui, as the operator gave it on 2026-12-26. Every page that names it reads it here. */
export const COMPANY = {
  name: "Qontinui Technologies GmbH",
  street: "Römerstraße 17",
  postcode: "41462",
  city: "Neuss",
  country: "Germany",
  countryCode: "DE",
} as const;

export const COMPANY_ADDRESS = `${COMPANY.street}, ${COMPANY.postcode} ${COMPANY.city}, ${COMPANY.country}`;
