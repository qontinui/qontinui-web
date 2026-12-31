/** The company behind Qontinui, as the operator gave it on 2026-12-26 and 27. Every page that names it reads it here. */
export const COMPANY = {
  name: "Qontinui Technologies GmbH",
  street: "Römerstraße 17",
  postcode: "41462",
  city: "Neuss",
  country: "Germany",
  countryCode: "DE",
  managingDirector: "Joshua Spinak",
  registerCourt: "Amtsgericht Neuss",
  registerNumber: "HRB 25783",
  phone: "+49 1515 7296980",
} as const;

export const COMPANY_ADDRESS = `${COMPANY.street}, ${COMPANY.postcode} ${COMPANY.city}, ${COMPANY.country}`;
