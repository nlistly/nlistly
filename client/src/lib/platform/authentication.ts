export type AuthenticationProvider = "ldap" | "saml";
export async function loadAuthenticationProvider(): Promise<AuthenticationProvider> {
  const response = await fetch("/api/auth/providers");
  if (!response.ok) throw new Error("Unable to load sign-in configuration. Please reload.");
  const body = await response.json();
  if (body?.provider !== "ldap" && body?.provider !== "saml")
    throw new Error("Unable to load sign-in configuration. Please reload.");
  return body.provider;
}

export const authenticationNavigation = { redirect: (url: string) => window.location.assign(url) };
export async function startSaml(
  path = "/api/auth/saml/login",
  body: Record<string, unknown> = {},
  csrfToken?: string
) {
  const response = await fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(csrfToken ? { "X-Installation-CSRF": csrfToken } : {}),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || typeof result.url !== "string" || new URL(result.url).protocol !== "https:")
    throw new Error("Unable to start organisation sign-in. Please retry.");
  authenticationNavigation.redirect(result.url);
}
