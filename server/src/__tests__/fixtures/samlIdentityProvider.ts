import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { SignedXml } from "xml-crypto";

/** Ephemeral self-signed IdP; never loads deployment secrets or contacts a directory. */
export function testIdentityProvider(
  appUrl = "https://nlistly.test",
  entryPoint = "https://idp.invalid/sso"
) {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? process.cwd(), "nlistly-saml-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
        "-subj",
        "/CN=synthetic-idp.invalid",
        "-days",
        "1",
      ],
      { stdio: "ignore" }
    );
    const key = readFileSync(join(dir, "key.pem"), "utf8");
    const cert = readFileSync(join(dir, "cert.pem"), "utf8");
    return {
      cert,
      key,
      env: {
        AUTH_PROVIDER: "saml",
        TRUST_PROXY: "1",
        SAML_APP_URL: appUrl,
        SAML_SP_ENTITY_ID: "urn:nlistly:test",
        SAML_IDP_ENTITY_ID: "urn:idp:test",
        SAML_ENTRY_POINT: entryPoint,
        SAML_IDP_CERT: cert,
        SAML_USERNAME_ATTRIBUTE: "account",
      },
      response(
        authorizeUrl: string,
        overrides: {
          audience?: string;
          issuer?: string;
          expired?: boolean;
          account?: string;
          recipient?: string;
          inResponseTo?: string;
          unsigned?: boolean;
          assertionId?: string;
          duplicateAccount?: boolean;
          accountAttribute?: string;
        } = {}
      ) {
        const url = new URL(authorizeUrl);
        const request = inflateRawSync(
          Buffer.from(url.searchParams.get("SAMLRequest")!, "base64")
        ).toString();
        const requestId = request.match(/\bID="([^"]+)"/)![1];
        const id = overrides.assertionId ?? `_${randomUUID()}`;
        const now = new Date().toISOString();
        const until = new Date(Date.now() + (overrides.expired ? -120_000 : 120_000)).toISOString();
        const before = new Date(Date.now() - 300_000).toISOString();
        const issuer = overrides.issuer ?? "urn:idp:test";
        const recipient = overrides.recipient ?? `${appUrl}/api/auth/saml/acs`;
        const inResponseTo = overrides.inResponseTo ?? requestId;
        const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${now}"><saml:Issuer>${issuer}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified">opaque-subject</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${inResponseTo}" Recipient="${recipient}" NotOnOrAfter="${until}" /></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${before}" NotOnOrAfter="${until}"><saml:AudienceRestriction><saml:Audience>${overrides.audience ?? "urn:nlistly:test"}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${now}" SessionIndex="test"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement><saml:Attribute Name="account"><saml:AttributeValue>${overrides.account ?? "jdoe"}</saml:AttributeValue></saml:Attribute><saml:Attribute Name="role"><saml:AttributeValue>admin</saml:AttributeValue></saml:Attribute><saml:Attribute Name="givenName"><saml:AttributeValue>Jane</saml:AttributeValue></saml:Attribute><saml:Attribute Name="sn"><saml:AttributeValue>Doe</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`;
        const signer = new SignedXml({
          privateKey: key,
          publicCert: cert,
          signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
          canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
        });
        signer.addReference({
          xpath: "/*",
          transforms: [
            "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
            "http://www.w3.org/2001/10/xml-exc-c14n#",
          ],
          digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
        });
        const attributes = overrides.duplicateAccount
          ? assertion.replace(
              "</saml:AttributeStatement>",
              '<saml:Attribute Name="account"><saml:AttributeValue>jdoe</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>'
            )
          : assertion;
        const content = overrides.accountAttribute
          ? attributes.replace('Name="account"', `Name="${overrides.accountAttribute}"`)
          : attributes;
        signer.computeSignature(content, {
          location: { reference: "//*[local-name()='Issuer']", action: "after" },
        });
        const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_${randomUUID()}" Version="2.0" IssueInstant="${now}" Destination="${recipient}" InResponseTo="${inResponseTo}"><saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success" /></samlp:Status>${overrides.unsigned ? assertion : signer.getSignedXml()}</samlp:Response>`;
        return {
          SAMLResponse: Buffer.from(xml).toString("base64"),
          RelayState: url.searchParams.get("RelayState")!,
        };
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
