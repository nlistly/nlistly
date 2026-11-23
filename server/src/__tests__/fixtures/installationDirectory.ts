import ldap from "ldapjs";

export async function createInstallationDirectory() {
  const base = "dc=fixture,dc=invalid";
  const serviceDn = `cn=service,${base}`;
  const userDn = `uid=networkadmin,${base}`;
  const password = "synthetic-directory-password";
  const servicePassword = "synthetic-service-password";
  const observations = { serviceBinds: 0, userBinds: 0, searches: 0 };
  const server = ldap.createServer();
  type Response = {
    end(): void;
    send(entry: { dn: string; attributes: Record<string, unknown> }): void;
  };
  type Next = (error?: unknown) => void;
  server.bind(serviceDn, (req: { credentials: string }, res: Response, next: Next) => {
    if (req.credentials !== servicePassword) return next(new ldap.InvalidCredentialsError());
    observations.serviceBinds++;
    res.end();
    next();
  });
  server.bind(userDn, (req: { credentials: string }, res: Response, next: Next) => {
    if (req.credentials !== password) return next(new ldap.InvalidCredentialsError());
    observations.userBinds++;
    res.end();
    next();
  });
  const attributes = {
    objectclass: ["person"],
    uid: "networkadmin",
    cn: "Network Administrator",
    givenName: "Network",
    sn: "Administrator",
    mail: "networkadmin@example.invalid",
    memberOf: [`cn=nlistly-users,ou=groups,${base}`],
  };

  server.search(
    base,
    (
      req: {
        filter: { matches(value: typeof attributes): boolean };
        connection: { ldap: { bindDN: { toString(): string } } };
      },
      res: Response,
      next: Next
    ) => {
      if (!ldap.parseDN(req.connection.ldap.bindDN.toString()).equals(serviceDn))
        return next(new ldap.InsufficientAccessRightsError());
      observations.searches++;
      if (req.filter.matches(attributes)) res.send({ dn: userDn, attributes });
      res.end();
      next();
    }
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return {
    environment: {
      LDAP_URL: server.url,
      LDAP_BASE_DN: base,
      LDAP_SEARCH_FILTER: "(uid={{username}})",
      LDAP_GROUP_BASE_DN: `ou=groups,${base}`,
      LDAP_AUTHORIZED_GROUP: "nlistly-users",
      LDAP_ADMIN_GROUP: "directory-admins",
      LDAP_BIND_DN: serviceDn,
      LDAP_BIND_CREDENTIALS: servicePassword,
    },
    username: "networkadmin",
    password,
    observations,
    close: () => new Promise<void>((resolve) => server.close(resolve)),
  };
}
