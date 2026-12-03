/**
 * What a connection's secret is called, and what to say of it, by its connector: the same words
 * on the Connections screen and on the assistant's card that binds one (#379, POLISH-013).
 */
export const CREDENTIAL: Record<string, { label: string; hint: string }> = {
  http: {
    label: "Token or key",
    hint: "Sent the way the settings say. Leave it empty for an API that needs none.",
  },
  smtp: { label: "Password", hint: "The mail server's password for the user above." },
  oauth2: {
    label: "Client secret",
    hint: "From the app you registered with the provider. Kept by Volvel: workers never receive it.",
  },
};

/** A connector of a bundle's own: its secret, in general words. */
export const ANY_CREDENTIAL = {
  label: "Secret",
  hint: "The password or key, when the system asks for one.",
};

/** A data source's secret: the database user's password. */
export const SOURCE_PASSWORD = {
  label: "Password",
  hint: "The database user's password. Leave it empty for a user who signs in without one.",
};
