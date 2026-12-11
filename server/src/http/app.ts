import dotenv from "dotenv";
import express, { type RequestHandler } from "express";
import session from "express-session";

import { existsSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ApplicantInput,
  ApplicantNoteInput,
  AvailabilityInput,
  AvailabilitySlotInput,
  FinalAssessmentResponse,
  HealthResponse,
  InterviewInput,
  InterviewQuestionInput,
  LocationHoursInput,
  PanelRequirementInput,
  Permission,
  RarStatusStage,
  RoomInput,
  SecurityRole,
  SecurityRoleInput,
  DisciplineLeadUpdate,
  ThemePreferenceInput,
  ThemeScheme,
} from "@nlistly/shared";
import {
  APPLICANT_NOTE_MAX_LENGTH,
  canEditEmployee,
  baseSecurityRoles,
  canonicalSpecialistAssignments,
  specialistRoles,
  hasAccessPermission,
  type SpecialistAssignment,
  checkBookingWindow,
  DEFAULT_TIME_ZONE,
  hasPermission,
  interviewReviewStages,
  isInterviewReviewType,
  weeklySlotsError,
} from "@nlistly/shared";
import { insideAvailability, MIN_PANEL_SIZE } from "../db/recruitment/suggestions.js";
import { vuetiwatchThemeNames } from "@nlistly/shared";
import { isAuthorizedUser, type LdapProfile } from "../auth/authorization.js";
import { configurePassport } from "../auth/passport.js";
import { authenticationProvider } from "../auth/saml.js";
import { samlRoutes, samlSameOrigin } from "../auth/samlRoutes.js";
import { createLdapAuthenticate } from "../auth/ldapAuthentication.js";
import { installationRoutes } from "../installation/routes.js";
import type { InstallationStore } from "../installation/store.js";
import { BoundedSessionStore, SESSION_TTL_MS } from "../auth/sessionStore.js";
import {
  createAuthenticationGuards,
  type AuthenticationLimits,
} from "../auth/authenticationGuards.js";
import { checkDatabase, db } from "../db/index.js";
import {
  createOrganisationStore,
  departmentScopesInput,
  organisationPathId,
  type OrganisationStore,
} from "../db/organisation/organisation.js";
import { createDepartmentScopeReviewBinding } from "./departmentScopeReview.js";
import { organisationRoutes } from "../features/organisation/organisationRoutes.js";
import { createTeamStore, type TeamStore } from "../db/organisation/teams.js";
import { teamRoutes } from "../features/organisation/teamRoutes.js";
import {
  currentOperationalScope,
  withOperationalAction,
  withOperationalScope,
} from "../db/scope/operationalScope.js";
import { createGraduateStore, type GraduateStore } from "../db/graduates/store.js";
import { graduateRoutes } from "../features/graduates/routes.js";
import { createInductionStore, type InductionStore } from "../db/induction/store.js";
import { inductionRoutes } from "../features/induction/routes.js";
import { inductionAdminRoutes } from "../features/induction/adminRoutes.js";
import { createRarStore, type RarStore } from "../db/recruitment/rars.js";
import { validateRarInput } from "../features/recruitment/rarInput.js";
import { createAdminStore, type AdminStore } from "../db/settings/admin.js";
import { roleClassificationRoutes } from "../features/settings/roleClassificationRoutes.js";
import {
  ApplicantIdentityError,
  createApplicantStore,
  type ApplicantStore,
} from "../db/recruitment/applicants.js";
import {
  createApplicantProfileStore,
  type ApplicantProfileStore,
} from "../db/recruitment/applicantProfiles.js";
import { applicantProfileRoutes } from "../features/recruitment/applicantProfileRoutes.js";
import {
  createApplicantNoteStore,
  type ApplicantNoteStore,
} from "../db/recruitment/applicantNotes.js";
import {
  createInterviewStore,
  InterviewBookingError,
  type InterviewStore,
} from "../db/recruitment/interviews.js";
import { createInterviewJobStore, type InterviewJobStore } from "../db/recruitment/interviewJob.js";
import { createInterviewJobRoutes } from "../features/recruitment/interviewJobRoutes.js";
import {
  createInterviewChatStore,
  type InterviewChatStore,
} from "../db/recruitment/interviewChat.js";
import { createInterviewChatRoutes } from "../features/recruitment/interviewChatRoutes.js";
import {
  createInterviewCalendarStore,
  type InterviewCalendarStore,
} from "../db/recruitment/interviewCalendar.js";
import { createAvailabilityStore, type AvailabilityStore } from "../db/scope/availability.js";
import {
  createSuggestionStore,
  DEFAULT_SUGGESTION_DAYS,
  MAX_SUGGESTION_DAYS,
  type SuggestionStore,
} from "../db/recruitment/suggestions.js";
import {
  createHomeActionStore,
  canRoleSeeAction,
  type HomeActionStore,
} from "../db/recruitment/homeActions.js";
import { parseHomeActionQuery } from "../features/recruitment/homeActionQuery.js";
import { createOfferStore, type OfferStore } from "../db/recruitment/offers.js";
import { createOfferRoutes } from "../features/recruitment/offerRoutes.js";
import { createEmployeeStore, type EmployeeStore } from "../db/people/employees.js";
import { validateEmployeeInput } from "../features/people/employeeInput.js";
import { CapabilityError } from "../features/capability/capabilityError.js";
import { capabilityRoutes } from "../features/capability/capabilityRoutes.js";
import { capabilitySkillsNoStore } from "../features/capability/capabilitySkillsRoutes.js";
import {
  createCapabilityAppointmentStore,
  validMobilityDepartments,
  type CapabilityAppointmentStore,
} from "../db/capability/capabilityAppointments.js";
import {
  createCapabilityFrameworkStore,
  type CapabilityFrameworkStore,
} from "../db/capability/capabilityFrameworks.js";
import {
  createCapabilityCatalogueStore,
  type CapabilityCatalogueStore,
} from "../db/capability/capabilityCatalogue.js";
import {
  createCapabilityReviewStore,
  type CapabilityReviewStore,
} from "../db/capability/capabilityReviews.js";
import {
  createCapabilityDevelopmentStore,
  type CapabilityDevelopmentStore,
} from "../db/capability/capabilityDevelopment.js";
import {
  createCapabilityExceptionStore,
  type CapabilityExceptionStore,
} from "../db/capability/capabilityExceptions.js";
import {
  createCapabilityTeamStore,
  type CapabilityTeamStore,
} from "../db/capability/capabilityTeams.js";
import {
  createCapabilityMobilityStore,
  type CapabilityMobilityStore,
} from "../db/capability/capabilityMobility.js";
import {
  createCapabilitySkillsStore,
  type CapabilitySkillsStore,
} from "../db/capability/capabilitySkills.js";
import { createReviewStore, type ReviewStore } from "../db/recruitment/review.js";
import { createReportStore, type ReportStore } from "../db/recruitment/reports.js";
import { createDataTransferStore, type DataTransferStore } from "../db/transfer/dataTransfer.js";
import { workdayRoutes } from "../features/recruitment/workdayRoutes.js";
import { employeeImportRoutes } from "../features/transfer/employeeImportRoutes.js";
import {
  createEmployeeImportStore,
  type EmployeeImportStore,
} from "../db/transfer/employeeImport.js";
import { historicalCapabilityRoutes } from "../features/transfer/historicalCapabilityRoutes.js";
import {
  createHistoricalCapabilityStore,
  type HistoricalCapabilityStore,
} from "../db/transfer/historicalCapability.js";
import { interviewSummaryScope } from "../features/recruitment/interviewPrivacy.js";
import { requisitionTemplateError } from "@nlistly/shared";
import {
  createRequisitionLinkSettingsStore,
  type RequisitionLinkSettingsStore,
} from "../db/settings/requisitionSettings.js";
import { createMenuSettingsStore, type MenuSettingsStore } from "../db/settings/menuSettings.js";
import { createFeedbackStore, type FeedbackStore } from "../db/settings/feedback.js";
import { feedbackInputError, type FeedbackInput } from "@nlistly/shared";
import { menuSettingsError, type MenuSettings } from "@nlistly/shared";
import { stringifyCsv } from "../features/transfer/csv.js";
import { createZip } from "../features/transfer/csvArchive.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

import { createNotificationRouter } from "../notifications/notificationRoutes.js";
import type { NotificationApplicationRoutes } from "../notifications/application.js";
import type { PushApplication } from "../push/application.js";
import { createPushRouter } from "../push/routes.js";

export type AppOptions = {
  installation?: InstallationStore;
  /** Same directory verification as login, but without creating an app session. */
  installationAuthenticate?: RequestHandler;
  onInstallationReady?: () => void | Promise<void>;
  notifications?: NotificationApplicationRoutes;
  push?: PushApplication;
  authenticate?: RequestHandler;
  sessionStore?: session.Store;
  inductionStore?: InductionStore;
  graduateStore?: GraduateStore;
  authenticationLimits?: AuthenticationLimits;
  databaseCheck?: () => Promise<boolean>;
  organisationStore?: Partial<OrganisationStore> &
    Pick<OrganisationStore, "scope" | "readSnapshot">;
  rarStore?: RarStore;
  adminStore?: AdminStore;
  teamStore?: TeamStore;
  applicantStore?: ApplicantStore;
  applicantProfileStore?: ApplicantProfileStore;
  applicantNoteStore?: ApplicantNoteStore;
  offerStore?: OfferStore;
  interviewStore?: InterviewStore;
  interviewJobStore?: InterviewJobStore;
  interviewChatStore?: InterviewChatStore;
  interviewCalendarStore?: InterviewCalendarStore;
  homeActionStore?: HomeActionStore;
  employeeStore?: EmployeeStore;
  reviewStore?: ReviewStore;
  reportStore?: ReportStore;
  availabilityStore?: AvailabilityStore;
  suggestionStore?: SuggestionStore;
  dataTransferStore?: DataTransferStore;
  employeeImportStore?: EmployeeImportStore;
  requisitionSettingsStore?: RequisitionLinkSettingsStore;
  menuSettingsStore?: MenuSettingsStore;
  feedbackStore?: FeedbackStore;
  capabilityAppointmentStore?: CapabilityAppointmentStore;
  capabilityFrameworkStore?: CapabilityFrameworkStore;
  capabilityCatalogueStore?: CapabilityCatalogueStore;
  capabilityReviewStore?: CapabilityReviewStore;
  capabilityDevelopmentStore?: CapabilityDevelopmentStore;
  capabilityExceptionStore?: CapabilityExceptionStore;
  capabilityTeamStore?: CapabilityTeamStore;
  capabilityMobilityStore?: CapabilityMobilityStore;
  capabilitySkillsStore?: CapabilitySkillsStore;
  historicalCapabilityStore?: HistoricalCapabilityStore;
  roleLookup?: (username: string) => Promise<SecurityRole | null | undefined>;
};

function isInvalidCredentialsError(error: unknown): boolean {
  const ldapError = error as { code?: number | string; name?: string };
  return ldapError.code === 49 || ldapError.name === "InvalidCredentialsError";
}

function normalizeAuthenticationErrors(authenticate: RequestHandler): RequestHandler {
  return (request, response, next) =>
    authenticate(request, response, (error) => {
      if (error && isInvalidCredentialsError(error)) {
        response.status(401).json({ error: "Incorrect username and/or password." });
        return;
      }
      next(error);
    });
}

const validateLogin: RequestHandler = (request, response, next) => {
  const { username, password } = (request.body ?? {}) as Record<string, unknown>;
  if (
    typeof username !== "string" ||
    username.length < 1 ||
    username.length > 256 ||
    typeof password !== "string" ||
    password.length < 1 ||
    password.length > 1024
  ) {
    response.status(400).json({ error: "A valid username and password are required." });
    return;
  }
  next();
};

export function createApp(options: AppOptions = {}) {
  const app = express();
  const provider = authenticationProvider();
  const auth = configurePassport();
  const authenticationGuards = createAuthenticationGuards(options.authenticationLimits);
  const authenticate = normalizeAuthenticationErrors(
    authenticationGuards.wrap(options.authenticate ?? createLdapAuthenticate(auth))
  );
  const databaseCheck = options.databaseCheck ?? checkDatabase;
  if (options.organisationStore && typeof options.organisationStore.readSnapshot !== "function") {
    throw new Error("Injected organisationStore must explicitly implement readSnapshot");
  }
  const organisationStore = { ...createOrganisationStore(db), ...options.organisationStore };
  const rarStore = options.rarStore ?? createRarStore();
  const adminStore = options.adminStore ?? createAdminStore();
  const applicantStore = options.applicantStore ?? createApplicantStore();
  const applicantProfileStore = options.applicantProfileStore ?? createApplicantProfileStore();
  const applicantNoteStore = options.applicantNoteStore ?? createApplicantNoteStore();
  const interviewStore = options.interviewStore ?? createInterviewStore();
  const interviewCalendarStore = options.interviewCalendarStore ?? createInterviewCalendarStore();
  const homeActionStore = options.homeActionStore ?? createHomeActionStore();
  const employeeStore = options.employeeStore ?? createEmployeeStore();
  const reviewStore = options.reviewStore ?? createReviewStore();
  const reportStore = options.reportStore ?? createReportStore();
  const availabilityStore = options.availabilityStore ?? createAvailabilityStore();
  const suggestionStore = options.suggestionStore ?? createSuggestionStore();
  const dataTransferStore = options.dataTransferStore ?? createDataTransferStore();
  // Only the employee's app role grants permissions, never LDAP group membership.
  // Missing or unassigned roles remain null and fail closed.
  const roleLookup =
    options.roleLookup ??
    (async (username: string) => {
      try {
        return (await employeeStore.findByNamecode(username))?.securityRole ?? null;
      } catch {
        return null;
      }
    });
  const roleForRequest = async (request: { user?: unknown }): Promise<SecurityRole | null> => {
    const user = request.user as LdapProfile | undefined;
    const username = user ? (user.uid ?? user.sAMAccountName ?? user.cn ?? "") : "";
    return (await roleLookup(username)) ?? null;
  };

  const requestAccess = async (request: express.Request) => {
    const scope = currentOperationalScope();
    if (options.roleLookup)
      return {
        role: await roleForRequest(request),
        assignments: scope?.specialistAssignments,
      };
    if (scope?.baseRole) return { role: scope.baseRole, assignments: scope.specialistAssignments };
    const employee = await employeeStore.findByNamecode(adminUser(request));
    return { role: employee?.securityRole ?? null, assignments: employee?.specialistAssignments };
  };
  const requestHasPermission = async (request: express.Request, permission: Permission) => {
    const { role, assignments } = await requestAccess(request);
    return hasAccessPermission(role, permission, assignments);
  };

  const sessionSecret = process.env.SESSION_SECRET;
  const signingSecret = sessionSecret ?? "development-only-session-secret";
  const isProdMode: boolean =
    process.env.NODE_ENV === undefined ||
    process.env.NODE_ENV === null ||
    !process.env.NODE_ENV.toLowerCase().startsWith("dev");
  if (!sessionSecret && isProdMode) {
    throw new Error("SESSION_SECRET must be configured in production");
  }

  app.disable("x-powered-by");
  app.use("/api", (_request, response, next) => {
    response.set("Cache-Control", "no-store");
    response.set("X-Content-Type-Options", "nosniff");
    next();
  });
  // Cache policy must also cover parser and outer scope/authentication denials.
  app.use("/api/capability/skills", capabilitySkillsNoStore);
  if (process.env.TRUST_PROXY === "1") {
    app.set("trust proxy", 1);
  }
  const jsonBody = express.json({ limit: "100kb" });
  // Process liveness is deliberately independent of database/setup readiness.
  app.get("/api/live", (_request, response) => response.json({ status: "alive" }));
  app.use(
    session({
      secret: signingSecret,
      store: options.sessionStore ?? new BoundedSessionStore(),
      resave: false,
      saveUninitialized: false,
      cookie: {
        maxAge: SESSION_TTL_MS,
        httpOnly: true,
        sameSite: provider === "saml" ? "none" : "lax",
        secure: provider === "saml" || (isProdMode && process.env.TRUST_PROXY === "1"),
      },
    })
  );
  app.use(auth.initialize());
  app.use(auth.session());
  app.get("/api/auth/providers", (_request, response) =>
    response.set("Cache-Control", "no-store").json({ provider })
  );
  if (provider === "saml") {
    const sameOrigin = samlSameOrigin(process.env.SAML_APP_URL!);
    app.use((request, response, next) =>
      request.path === "/api/auth/saml/acs" && request.method === "POST"
        ? next()
        : sameOrigin(request, response, next)
    );
    app.use(
      samlRoutes({
        limit: authenticationGuards.ip,
        installation: options.installation,
        onReady: options.onInstallationReady,
      })
    );
    app.post(
      ["/api/auth/login", "/api/installation/ldap", "/api/installation/complete"],
      (_request, response) => response.status(404).end()
    );
  }
  if (options.installation)
    app.use(
      "/api",
      installationRoutes(options.installation, {
        authenticate:
          options.installationAuthenticate ??
          createLdapAuthenticate(auth, { establishSession: false }),
        limits: options.authenticationLimits,
        onReady: options.onInstallationReady,
      })
    );

  if (provider === "ldap") {
    app.use("/api", (request, response, next) => {
      if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return next();
      const origin = request.get("Origin");
      const site = request.get("Sec-Fetch-Site");
      const expected = `${request.protocol}://${request.get("Host")}`;
      if (
        (origin !== undefined && origin !== expected) ||
        site === "cross-site" ||
        site === "same-site"
      ) {
        response.status(403).json({ error: "Requests must originate from this application." });
        return;
      }
      next();
    });
  }

  app.get("/api/health", async (_request, response) => {
    const databaseConnected = await databaseCheck();
    const payload: HealthResponse = {
      status: databaseConnected ? "ok" : "degraded",
      api: "connected",
      service: "nlistly-api",
      database: databaseConnected ? "connected" : "unavailable",
    };
    response.status(databaseConnected ? 200 : 503).json(payload);
  });

  app.post(
    "/api/auth/login",
    authenticationGuards.ip,
    jsonBody,
    validateLogin,
    authenticationGuards.account,
    authenticate,
    async (request, response, next) => {
      const user = request.user as LdapProfile;
      const requiredGroup = process.env.LDAP_AUTHORIZED_GROUP ?? "nlistly-users";
      if (!user.authorizedByGroupSearch && !isAuthorizedUser(user, requiredGroup)) {
        request.logout(() =>
          response.status(403).json({ error: "You are not authorized to use nlistly." })
        );
        return;
      }
      const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
      try {
        const employee = await employeeStore.findByNamecode(username);
        response.json({
          username,
          displayName: user.displayName ?? user.cn,
          role: options.roleLookup
            ? await roleForRequest(request)
            : (employee?.securityRole ?? null),
          ...(employee?.specialistAssignments && {
            specialistAssignments: employee.securityRole ? employee.specialistAssignments : [],
          }),
          employeeId: employee?.id ?? null,
          firstName: employee?.firstName ?? null,
          lastName: employee?.lastName ?? null,
          preferredScheme: employee?.themeScheme ?? null,
          preferredMode: employee?.themeMode ?? null,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  app.use((request, response, next) =>
    request.path.toLowerCase().startsWith("/api/data-transfer/historical/") ||
    request.path.toLowerCase().startsWith("/api/data-transfer/workday/") ||
    request.path.toLowerCase().startsWith("/api/data-transfer/employees/") ||
    /^\/api\/me\/push(?:\/|$)/i.test(request.path) ||
    (options.notifications &&
      (request.path === "/api/admin/email" || request.path.startsWith("/api/admin/email/")))
      ? next()
      : jsonBody(request, response, next)
  );

  app.get("/api/auth/me", async (request, response, next) => {
    if (!request.isAuthenticated()) {
      response.status(401).json({ error: "Authentication required." });
      return;
    }
    const user = request.user as LdapProfile;
    const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
    try {
      const employee = await employeeStore.findByNamecode(username);
      response.json({
        username,
        displayName: user.displayName ?? user.cn,
        role: options.roleLookup ? await roleForRequest(request) : (employee?.securityRole ?? null),
        ...(employee?.specialistAssignments && {
          specialistAssignments: employee.securityRole ? employee.specialistAssignments : [],
        }),
        employeeId: employee?.id ?? null,
        firstName: employee?.firstName ?? null,
        lastName: employee?.lastName ?? null,
        preferredScheme: employee?.themeScheme ?? null,
        preferredMode: employee?.themeMode ?? null,
      });
    } catch (error) {
      next(error);
    }
  });

  const requireAuthentication: RequestHandler = (request, response, next) => {
    if (!request.isAuthenticated()) {
      response.status(401).json({ error: "Authentication required." });
      return;
    }
    next();
  };

  const adminUser = (request: express.Request) => {
    const user = request.user as LdapProfile;
    return user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown";
  };

  const scopeReviewBinding = createDepartmentScopeReviewBinding(
    signingSecret,
    adminUser,
    async (request) => (await employeeStore.findByNamecode(adminUser(request)))?.id
  );

  const requirePermissions =
    (...permissions: Permission[]): RequestHandler =>
    async (request, response, next) => {
      try {
        const { role, assignments } = await requestAccess(request);
        const granted = permissions.find((permission) =>
          hasAccessPermission(role, permission, assignments)
        );
        if (!granted) {
          response
            .status(403)
            .json({ error: "You do not have permission to perform this action." });
          return;
        }
        withOperationalAction(granted, next);
      } catch (error) {
        next(error);
      }
    };

  if (options.push) {
    app.use(
      "/api/me/push",
      createPushRouter({
        ...options.push.routes,
        guards: [requireAuthentication, requirePermissions("view:org")],
        username: adminUser,
      })
    );
  }

  if (options.notifications) {
    const guards = [requireAuthentication, requirePermissions("manage:settings")];
    // Guard before parsing: a bounded inline logo may exceed ordinary 100kb
    // JSON, but anonymous/non-admin callers never get a large-body parser.
    app.use("/api/admin/email", ...guards, express.json({ limit: "256kb" }));
    app.use(
      createNotificationRouter({
        ...options.notifications,
        guards,
        writeGuards: guards,
        username: adminUser,
      })
    );
  }

  // Reads share one repeatable-read snapshot; writes and audited exports use fresh transactions.
  app.use("/api", async (request, response, next) => {
    // Match Express's case-insensitive, non-strict route semantics. This is
    // route classification only, never account/identifier normalisation.
    const routePath = request.path.toLowerCase().replace(/\/+$/, "");
    if (
      !request.isAuthenticated() ||
      routePath.startsWith("/auth/") ||
      routePath === "/health" ||
      routePath.startsWith("/data-transfer/workday/")
    ) {
      next();
      return;
    }
    const profile = request.user as LdapProfile;

    // Navigation may upgrade a legacy settings row in its own write transaction.
    // Private readers authorise their full projection with current locking reads
    // and recheck participants/appointments after waits. An outer snapshot would
    // weaken revocation or mix transactions.
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      (routePath === "/navigation" ||
        /^\/capability\/reviews\/[^/]+\/actions$/.test(routePath) ||
        /^\/capability\/competencies\/[^/]+\/frameworks$/.test(routePath))
    ) {
      next();
      return;
    }
    const username = profile.uid ?? profile.sAMAccountName ?? profile.cn ?? "";
    if (
      (request.method !== "GET" && request.method !== "HEAD") ||
      routePath === "/data-transfer/export"
    ) {
      try {
        withOperationalScope(await organisationStore.scope(username), () => next());
      } catch (error) {
        next(error);
      }
      return;
    }
    const abort = new AbortController();
    let finish!: () => void;
    const completed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const closed = () => {
      if (!response.writableFinished) abort.abort(new Error("HTTP read aborted"));
      finish();
    };
    response.once("finish", finish);
    response.once("close", closed);
    try {
      await organisationStore.readSnapshot(
        username,
        async () => {
          if (abort.signal.aborted) return;
          next();
          await completed;
        },
        { signal: abort.signal }
      );
    } catch (error) {
      if (!response.destroyed && !response.writableEnded) next(error);
    } finally {
      response.off("finish", finish);
      response.off("close", closed);
    }
  });

  app.put("/api/me/theme", requireAuthentication, async (request, response, next) => {
    const input = validateThemePreference(request.body);
    if (!input) {
      response.status(400).json({
        error:
          "Invalid theme preference: mode must be 'system', 'light', or 'dark'; scheme must be Default (corporate) or a supported Vuetiwatch theme.",
      });
      return;
    }
    const user = request.user as LdapProfile;
    const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
    try {
      const employee = await employeeStore.findByNamecode(username);
      if (!employee) {
        response.status(409).json({
          error:
            "No employee record is linked to this account, so theme preferences cannot be saved. Contact an admin to link your account.",
        });
        return;
      }
      const saved = await employeeStore.setTheme(employee.id, input.scheme, input.mode, username);
      if (!saved) {
        response.status(409).json({ error: "The linked employee changed. Sign in again." });
        return;
      }
      response.json({ scheme: input.scheme, mode: input.mode });
    } catch (error) {
      next(error);
    }
  });

  // Self-service availability resolves the employee from the session, never the body.
  app.get("/api/me/availability", requireAuthentication, async (request, response, next) => {
    try {
      const employee = await employeeStore.findByNamecode(adminUser(request));
      if (!employee) {
        response.status(409).json({
          error:
            "No employee record is linked to this account, so availability cannot be read. Contact an admin to link your account.",
        });
        return;
      }
      response.json(await availabilityStore.forEmployee(employee.id));
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/me/availability", requireAuthentication, async (request, response, next) => {
    try {
      const result = validateAvailabilityInput(request.body);
      if ("error" in result) {
        response.status(400).json({ error: result.error });
        return;
      }
      const employee = await employeeStore.findByNamecode(adminUser(request));
      if (!employee) {
        response.status(409).json({
          error:
            "No employee record is linked to this account, so availability cannot be saved. Contact an admin to link your account.",
        });
        return;
      }
      const saved = await availabilityStore.save(employee.id, result.input, adminUser(request));
      if (!saved) {
        response.status(409).json({ error: "No employee record is linked to this account." });
        return;
      }
      response.json(saved);
    } catch (error) {
      next(error);
    }
  });

  app.use(
    "/api",
    organisationRoutes(
      organisationStore,
      requireAuthentication,
      requirePermissions,
      adminUser,
      scopeReviewBinding
    )
  );
  app.use(
    "/api/teams",
    teamRoutes({
      store: options.teamStore ?? createTeamStore(),
      username: adminUser,
      role: roleForRequest,
    })
  );

  app.use(
    "/api/interviews",
    createInterviewChatRoutes({
      store: options.interviewChatStore ?? createInterviewChatStore(),
      requireAuthentication,
      username: adminUser,
    })
  );

  app.use(
    "/api/interviews",
    createInterviewJobRoutes({
      store: options.interviewJobStore ?? createInterviewJobStore(),
      requireAuthentication,
      username: adminUser,
      readSnapshot: (username, action) => organisationStore.readSnapshot(username, action),
    })
  );

  app.use(
    "/api/graduates",
    requireAuthentication,
    graduateRoutes(
      options.graduateStore ?? createGraduateStore(),
      adminUser,
      requirePermissions("manage:graduates")
    )
  );
  const inductionStore = options.inductionStore ?? createInductionStore();
  app.use(
    "/api/induction",
    requireAuthentication,
    requirePermissions("manage:induction"),
    inductionRoutes(inductionStore, adminUser)
  );
  app.use(
    "/api/admin/induction",
    requireAuthentication,
    requirePermissions("manage:settings"),
    inductionAdminRoutes(inductionStore, adminUser)
  );

  const feedbackStore = options.feedbackStore ?? createFeedbackStore();
  app.post(
    "/api/feedback",
    requireAuthentication,
    requirePermissions("view:org"),
    async (request, response, next) => {
      const error = feedbackInputError(request.body);
      if (error) {
        response.status(400).json({ error });
        return;
      }
      try {
        const result = await feedbackStore.submit(
          request.body as FeedbackInput,
          adminUser(request)
        );
        if (result.status === "forbidden") {
          response.status(403).json({ error: "Active application access is required." });
          return;
        }
        if (result.status === "conflict") {
          response.status(409).json({
            error:
              "This submission identifier has already been used for different feedback. Close and reopen the feedback dialog.",
          });
          return;
        }
        if (result.status === "submitted")
          response.set("Cache-Control", "no-store").status(201).json({ id: result.id });
      } catch (error) {
        next(error);
      }
    }
  );
  app.get(
    "/api/admin/feedback",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (_request, response, next) => {
      try {
        response.set("Cache-Control", "no-store").json(await feedbackStore.list());
      } catch (error) {
        next(error);
      }
    }
  );
  app.delete(
    "/api/admin/feedback/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      const raw = request.params.id;
      if (
        typeof raw !== "string" ||
        !/^[1-9]\d*$/.test(raw) ||
        !Number.isSafeInteger(Number(raw))
      ) {
        response.status(400).json({ error: "Invalid feedback identifier." });
        return;
      }
      try {
        const result = await feedbackStore.remove(Number(raw), adminUser(request));
        if (result === "forbidden") {
          response.status(403).json({ error: "An active administrator is required." });
          return;
        }
        if (result === "not-found") {
          response.status(404).json({ error: "Feedback not found." });
          return;
        }
        response.status(204).end();
      } catch (error) {
        next(error);
      }
    }
  );

  const menuSettings = options.menuSettingsStore ?? createMenuSettingsStore();
  app.get(
    "/api/navigation",
    requireAuthentication,
    requirePermissions("view:org"),
    async (_request, response, next) => {
      try {
        response.set("Cache-Control", "no-store").json(await menuSettings.get());
      } catch (error) {
        next(error);
      }
    }
  );
  app.get(
    "/api/admin/menu/reset-context",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      response.set("Cache-Control", "no-store");
      try {
        const context = await menuSettings.resetContext(adminUser(request));
        if (!context) {
          response.status(403).json({ error: "An active administrator is required." });
          return;
        }
        response.json(context);
      } catch (error) {
        next(error);
      }
    }
  );
  app.post(
    "/api/admin/menu/reset",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      response.set("Cache-Control", "no-store");
      const body = request.body;
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== "version") ||
        !Number.isSafeInteger(body.version) ||
        body.version < 1
      ) {
        response.status(400).json({ error: "A current menu version is required." });
        return;
      }
      try {
        const result = await menuSettings.reset(body.version, adminUser(request));
        if (result.status === "stale") {
          response.status(409).json({
            error:
              "Menu configuration changed. Start Restore defaults again to confirm the current version.",
          });
          return;
        }
        if (result.status === "forbidden") {
          response.status(403).json({ error: "An active administrator is required." });
          return;
        }
        if (result.status === "updated") response.json(result.settings);
      } catch (error) {
        next(error);
      }
    }
  );
  app.put(
    "/api/admin/menu",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      const error = menuSettingsError(request.body);
      if (error) {
        response.status(400).json({ error });
        return;
      }
      try {
        const result = await menuSettings.update(request.body as MenuSettings, adminUser(request));
        if (result.status === "stale") {
          response
            .status(409)
            .json({ error: "Menu configuration changed. Reload before saving again." });
          return;
        }
        if (result.status === "forbidden") {
          response.status(403).json({ error: "An active administrator is required." });
          return;
        }
        if (result.status === "updated")
          response.set("Cache-Control", "no-store").json(result.settings);
      } catch (error) {
        next(error);
      }
    }
  );

  const requisitionSettings =
    options.requisitionSettingsStore ?? createRequisitionLinkSettingsStore();
  app
    .route("/api/admin/requisition-links")
    .all(requireAuthentication, requirePermissions("manage:settings"))
    .get(async (_request, response, next) => {
      try {
        response.set("Cache-Control", "no-store").json(await requisitionSettings.get());
      } catch (error) {
        next(error);
      }
    })
    .put(async (request, response, next) => {
      const body = request.body as Record<string, unknown> | null;
      if (
        !body ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => !["rar", "req", "version"].includes(key)) ||
        (body.rar !== null && typeof body.rar !== "string") ||
        (body.req !== null && typeof body.req !== "string") ||
        !Number.isSafeInteger(body.version) ||
        typeof body.version !== "number" ||
        body.version < 1
      ) {
        response
          .status(400)
          .json({ error: "Provide RAR and REQ templates and the current settings version." });
        return;
      }
      const rar = typeof body.rar === "string" ? body.rar.trim() || null : null;
      const req = typeof body.req === "string" ? body.req.trim() || null : null;
      const error = requisitionTemplateError(rar, "rar") ?? requisitionTemplateError(req, "req");
      if (error) {
        response.status(400).json({ error });
        return;
      }
      try {
        const result = await requisitionSettings.update(
          { rar, req, version: body.version },
          adminUser(request)
        );
        if (result.status === "stale") {
          response
            .status(409)
            .json({ error: "Link settings changed. Reload the settings before saving again." });
          return;
        }
        if (result.status === "forbidden") {
          response.status(403).json({ error: "An active settings administrator is required." });
          return;
        }
        response.set("Cache-Control", "no-store").json(result.settings);
      } catch (error) {
        next(error);
      }
    });

  app.get(
    "/api/admin",
    requireAuthentication,
    requirePermissions("view:settings"),
    async (_request, response, next) => {
      try {
        response.json(await adminStore.list());
      } catch (error) {
        next(error);
      }
    }
  );

  app.use(
    "/api/admin",
    roleClassificationRoutes(
      adminStore,
      requireAuthentication,
      requirePermissions("manage:settings"),
      adminUser
    )
  );
  app.use(
    "/api/capability",
    capabilityRoutes({
      appointments: options.capabilityAppointmentStore ?? createCapabilityAppointmentStore(),
      frameworks: options.capabilityFrameworkStore ?? createCapabilityFrameworkStore(),
      catalogue: options.capabilityCatalogueStore ?? createCapabilityCatalogueStore(),
      reviews: options.capabilityReviewStore ?? createCapabilityReviewStore(),
      development: options.capabilityDevelopmentStore ?? createCapabilityDevelopmentStore(),
      exceptions: options.capabilityExceptionStore ?? createCapabilityExceptionStore(),
      teams: options.capabilityTeamStore ?? createCapabilityTeamStore(),
      mobility: options.capabilityMobilityStore ?? createCapabilityMobilityStore(),
      skills: options.capabilitySkillsStore ?? createCapabilitySkillsStore(),
      username: adminUser,
      role: roleForRequest,
    })
  );
  app.use(
    "/api/applicant-profiles",
    applicantProfileRoutes(
      applicantProfileStore,
      requireAuthentication,
      requirePermissions("manage:applicants"),
      requirePermissions("manage:people")
    )
  );

  app.post(
    "/api/admin/roles",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const input = validateRoleInput(request.body);
        if (!input) {
          response.status(400).json({
            error: "A valid role name, title, pay band, and competency are required.",
          });
          return;
        }
        if (!(await adminStore.findCompetency(input.competencyId))) {
          response.status(400).json({ error: "Select an existing competency and discipline." });
          return;
        }
        if (!(await adminStore.findPayBand(input.payBandId))) {
          response.status(400).json({ error: "Select an existing pay band." });
          return;
        }
        response.status(201).json(await adminStore.createRole(input, adminUser(request)));
      } catch (error) {
        next(error);
      }
    }
  );
  app.patch(
    "/api/admin/roles/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const input = validateRoleInput(request.body);
        if (!id || !input) {
          response.status(400).json({ error: "A valid role and complete fields are required." });
          return;
        }
        if (!(await adminStore.findCompetency(input.competencyId))) {
          response.status(400).json({ error: "Select an existing competency and discipline." });
          return;
        }
        if (!(await adminStore.findPayBand(input.payBandId))) {
          response.status(400).json({ error: "Select an existing pay band." });
          return;
        }
        const role = await adminStore.updateRole(id, input, adminUser(request));
        if (!role) {
          response.status(404).json({ error: "Role not found." });
          return;
        }
        response.json(role);
      } catch (error) {
        next(error);
      }
    }
  );
  app.delete(
    "/api/admin/roles/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid role is required." });
          return;
        }
        if (!(await adminStore.removeRole(id, adminUser(request)))) {
          response.status(404).json({ error: "Role not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/admin/locations",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const input = validateNameInput(request.body);
        if (!input) {
          response.status(400).json({ error: "A valid location name is required." });
          return;
        }
        response.status(201).json(await adminStore.createLocation(input, adminUser(request)));
      } catch (error) {
        next(error);
      }
    }
  );
  app.patch(
    "/api/admin/locations/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const input = validateNameInput(request.body);
        if (!id || !input) {
          response.status(400).json({ error: "A valid location and name are required." });
          return;
        }
        const location = await adminStore.updateLocation(id, input, adminUser(request));
        if (!location) {
          response.status(404).json({ error: "Location not found." });
          return;
        }
        response.json(location);
      } catch (error) {
        next(error);
      }
    }
  );
  // Keep hours separate from renames; the location's IANA zone drives booking checks.
  app.patch(
    "/api/admin/locations/:id/hours",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid location ID." });
          return;
        }
        const hours = validateLocationHours(request.body);
        if (!hours) {
          response.status(400).json({
            error:
              "A valid time zone and opening/closing times (HH:MM) are required, with opening before closing.",
          });
          return;
        }
        const updated = await adminStore.setLocationHours(id, hours, adminUser(request));
        if (!updated) {
          response.status(404).json({ error: "Location not found." });
          return;
        }
        response.json(updated);
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/admin/locations/:id/rooms",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid location ID." });
          return;
        }
        const input = validateRoomInput(request.body);
        if (!input) {
          response.status(400).json({ error: "A room name of 1 to 100 characters is required." });
          return;
        }
        const result = await adminStore.createRoom(id, input, adminUser(request));
        if (result.status !== "ok") {
          if (result.status === "no_location") {
            response.status(404).json({ error: "Location not found." });
          } else {
            response
              .status(409)
              .json({ error: `This location already has a room called "${input.name}".` });
          }
          return;
        }
        response.status(201).json(result.room);
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/admin/rooms/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid room ID." });
          return;
        }
        const input = validateRoomInput(request.body);
        if (!input) {
          response.status(400).json({ error: "A room name of 1 to 100 characters is required." });
          return;
        }
        const result = await adminStore.updateRoom(id, input, adminUser(request));
        if (result.status !== "ok") {
          if (result.status === "not_found") {
            response.status(404).json({ error: "Room not found." });
          } else {
            response
              .status(409)
              .json({ error: `This location already has a room called "${input.name}".` });
          }
          return;
        }
        response.json(result.room);
      } catch (error) {
        next(error);
      }
    }
  );

  app.delete(
    "/api/admin/rooms/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid room ID." });
          return;
        }
        const result = await adminStore.removeRoom(id, adminUser(request));
        if (result.status === "not_found") {
          response.status(404).json({ error: "Room not found." });
          return;
        }
        if (result.status === "in_use") {
          response.status(409).json({
            error: `This room is used by ${result.interviewCount} interview${result.interviewCount === 1 ? "" : "s"} and cannot be deleted.`,
          });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.delete(
    "/api/admin/locations/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid location is required." });
          return;
        }
        if (!(await adminStore.removeLocation(id, adminUser(request)))) {
          response.status(404).json({ error: "Location not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/admin/statuses",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const input = validateStatusInput(request.body);
        if (!input) {
          response.status(400).json({
            error: "A valid status name, order and six-digit hex colour (#RRGGBB) are required.",
          });
          return;
        }
        response.status(201).json(await adminStore.createStatus(input, adminUser(request)));
      } catch (error) {
        next(error);
      }
    }
  );
  app.patch(
    "/api/admin/statuses/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const input = validateStatusInput(request.body);
        if (!id || !input) {
          response.status(400).json({
            error:
              "A valid status, complete fields and six-digit hex colour (#RRGGBB) are required.",
          });
          return;
        }
        const status = await adminStore.updateStatus(id, input, adminUser(request));
        if (!status) {
          response.status(404).json({ error: "Status not found." });
          return;
        }
        response.json(status);
      } catch (error) {
        next(error);
      }
    }
  );
  app.delete(
    "/api/admin/statuses/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid status is required." });
          return;
        }
        if (!(await adminStore.removeStatus(id, adminUser(request)))) {
          response.status(404).json({ error: "Status not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/admin/teams",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const input = validateTeamInput(request.body);
        if (!input) {
          response.status(400).json({ error: "A valid team name is required." });
          return;
        }
        response.status(201).json(await adminStore.createTeam(input, adminUser(request)));
      } catch (error) {
        next(error);
      }
    }
  );
  app.patch(
    "/api/admin/teams/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const input = validateTeamInput(request.body);
        if (!id || !input) {
          response.status(400).json({ error: "A valid team and name are required." });
          return;
        }
        const team = await adminStore.updateTeam(id, input, adminUser(request));
        if (!team) {
          response.status(404).json({ error: "Team not found." });
          return;
        }
        response.json(team);
      } catch (error) {
        next(error);
      }
    }
  );
  app.delete(
    "/api/admin/teams/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid team is required." });
          return;
        }
        if (!(await adminStore.removeTeam(id, adminUser(request)))) {
          response.status(404).json({ error: "Team not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/admin/questions",
    requireAuthentication,
    requirePermissions("manage:question-bank"),
    async (request, response, next) => {
      try {
        const input = validateQuestionInput(request.body);
        if (!input) {
          response
            .status(400)
            .json({ error: "A question with a valid interview type is required." });
          return;
        }
        const applicabilityError = questionApplicabilityError(input);
        if (applicabilityError) {
          response.status(400).json({ error: applicabilityError });
          return;
        }
        response.status(201).json(await adminStore.createQuestion(input, adminUser(request)));
      } catch (error) {
        next(error);
      }
    }
  );
  app.patch(
    "/api/admin/questions/:id",
    requireAuthentication,
    requirePermissions("manage:question-bank"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid question ID." });
          return;
        }
        const input = validateQuestionInput(request.body);
        if (!input) {
          response
            .status(400)
            .json({ error: "A question with a valid interview type is required." });
          return;
        }
        const applicabilityError = questionApplicabilityError(input);
        if (applicabilityError) {
          response.status(400).json({ error: applicabilityError });
          return;
        }
        const question = await adminStore.updateQuestion(id, input, adminUser(request));
        if (!question) {
          response.status(404).json({ error: "Question not found." });
          return;
        }
        response.json(question);
      } catch (error) {
        next(error);
      }
    }
  );
  // Disabling is reversible and stops new adoption; deletion is separately admin-only.
  app.patch(
    "/api/admin/questions/:id/active",
    requireAuthentication,
    requirePermissions("manage:question-bank"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid question ID." });
          return;
        }
        const active = (request.body as Record<string, unknown> | undefined)?.active;
        if (typeof active !== "boolean") {
          response.status(400).json({ error: "A boolean `active` value is required." });
          return;
        }
        const question = await adminStore.setQuestionActive(id, active, adminUser(request));
        if (!question) {
          response.status(404).json({ error: "Question not found." });
          return;
        }
        response.json(question);
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/admin/interview-types/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid interview type ID." });
          return;
        }
        const durationMinutes = (request.body as Record<string, unknown> | undefined)
          ?.durationMinutes;
        if (
          typeof durationMinutes !== "number" ||
          !Number.isInteger(durationMinutes) ||
          durationMinutes < 1 ||
          durationMinutes > 480
        ) {
          response.status(400).json({ error: "A duration of 1 to 480 minutes is required." });
          return;
        }
        const updated = await adminStore.setInterviewTypeDuration(
          id,
          durationMinutes,
          adminUser(request)
        );
        if (!updated) {
          response.status(404).json({ error: "Interview type not found." });
          return;
        }
        response.json(updated);
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/admin/interview-types/:id/panel-requirements",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid interview type ID." });
          return;
        }
        const input = validatePanelRequirementInput(request.body);
        if (!input) {
          response
            .status(400)
            .json({ error: "A job role and a required count of 1 to 20 are required." });
          return;
        }
        const result = await adminStore.createPanelRequirement(id, input, adminUser(request));
        if (result.status !== "ok") {
          if (result.status === "no_type") {
            response.status(404).json({ error: "Interview type not found." });
          } else {
            response.status(409).json({ error: "This interview type already requires that role." });
          }
          return;
        }
        response.status(201).json(result.requirement);
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/admin/panel-requirements/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid requirement ID." });
          return;
        }
        const input = validatePanelRequirementInput(request.body);
        if (!input) {
          response
            .status(400)
            .json({ error: "A job role and a required count of 1 to 20 are required." });
          return;
        }
        const result = await adminStore.updatePanelRequirement(id, input, adminUser(request));
        if (result.status !== "ok") {
          if (result.status === "not_found") {
            response.status(404).json({ error: "Requirement not found." });
          } else {
            response.status(409).json({ error: "This interview type already requires that role." });
          }
          return;
        }
        response.json(result.requirement);
      } catch (error) {
        next(error);
      }
    }
  );

  app.delete(
    "/api/admin/panel-requirements/:id",
    requireAuthentication,
    requirePermissions("manage:settings"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid requirement ID." });
          return;
        }
        if (!(await adminStore.removePanelRequirement(id, adminUser(request)))) {
          response.status(404).json({ error: "Requirement not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.delete(
    "/api/admin/questions/:id",
    requireAuthentication,
    requirePermissions("delete:questions"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid question ID." });
          return;
        }
        if (!(await adminStore.removeQuestion(id, adminUser(request)))) {
          response.status(404).json({ error: "Question not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );
  app.put(
    "/api/admin/questions/reorder",
    requireAuthentication,
    requirePermissions("manage:question-bank"),
    async (request, response, next) => {
      try {
        const rawOrder = Array.isArray(request.body?.order) ? request.body.order : [];
        const order = rawOrder.map((entry: unknown) => Number(entry));
        if (
          order.length === 0 ||
          order.some((entry: number) => !Number.isInteger(entry) || entry <= 0)
        ) {
          response
            .status(400)
            .json({ error: "A list of question IDs in the desired order is required." });
          return;
        }
        if (!(await adminStore.reorderQuestions(order, adminUser(request)))) {
          response
            .status(400)
            .json({ error: "The provided question IDs are invalid or duplicate." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/admin/question-bank",
    requireAuthentication,
    requirePermissions("manage:question-bank"),
    async (_request, response, next) => {
      try {
        const data = (await adminStore.list()) as { roles: unknown; questions: unknown };
        response.json({ roles: data.roles, questions: data.questions });
      } catch (error) {
        next(error);
      }
    }
  );

  app.use(
    "/api/data-transfer/employees",
    employeeImportRoutes(
      options.employeeImportStore ?? createEmployeeImportStore(),
      requireAuthentication,
      requirePermissions("import:employees"),
      adminUser
    )
  );

  // Workday remains pipeline work. Sensitive full backups instead require
  // explicit administrator custody; this never grants private-review access.
  app.use(
    "/api/data-transfer/workday",
    workdayRoutes(
      dataTransferStore,
      requireAuthentication,
      requirePermissions("import:workday"),
      adminUser,
      (request, { csv, options }) =>
        organisationStore.readSnapshot(adminUser(request), async () => {
          if (!(await requestHasPermission(request, "import:workday"))) {
            throw new CapabilityError(
              403,
              "import_authority_required",
              "Workday import access required"
            );
          }
          return options
            ? dataTransferStore.previewWorkday(csv, options)
            : dataTransferStore.previewWorkday(csv);
        })
    )
  );
  app.use(
    "/api/data-transfer/historical",
    historicalCapabilityRoutes(
      options.historicalCapabilityStore ?? createHistoricalCapabilityStore(),
      requireAuthentication,
      requirePermissions("view:capability"),
      adminUser
    )
  );

  app.get(
    "/api/data-transfer/export",
    requireAuthentication,
    requirePermissions("export:data"),
    async (request, response) => {
      response.set("Cache-Control", "no-store");
      response.set("X-Content-Type-Options", "nosniff");
      try {
        const { datasets, manifest, actor, generatedAt, auditId } =
          await dataTransferStore.exportSensitive(adminUser(request));
        const files = datasets.map((dataset) => ({
          name: dataset.filename,
          contents: stringifyCsv(dataset.rows, dataset.columns),
        }));
        files.push({
          name: "manifest.csv",
          contents: stringifyCsv(
            manifest.map((entry) => ({ file: entry.filename, rows: entry.rows })),
            ["file", "rows"]
          ),
        });
        files.push({
          name: "export_info.csv",
          contents: stringifyCsv(
            [
              {
                generatedAt,
                actor,
                auditId,
                format: "One CSV per nlistly database table",
                auditPolicy: "Current export audit committed after snapshot; referenced by auditId",
              },
            ],
            ["generatedAt", "actor", "auditId", "format", "auditPolicy"]
          ),
        });
        const archive = createZip(files, new Date(generatedAt));
        response.set("X-Export-Audit-Id", String(auditId));
        response.set(
          "Content-Disposition",
          `attachment; filename="nlistly-export-${generatedAt.slice(0, 10)}.zip"`
        );
        response.type("application/zip").send(archive);
      } catch (error) {
        if (error instanceof CapabilityError && error.status === 403) {
          response.status(403).json({ code: error.code, error: error.message });
          return;
        }
        // Storage errors may contain SQL and private evidence: never forward/log.
        response
          .status(500)
          .json({ code: "export_failed", error: "Unable to create the sensitive backup." });
      }
    }
  );

  app.get(
    "/api/rars",
    requireAuthentication,
    requirePermissions("manage:rar"),
    async (_request, response, next) => {
      try {
        response.json(await rarStore.list());
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/rar-options",
    requireAuthentication,
    requirePermissions("manage:rar"),
    async (_request, response, next) => {
      try {
        response.json(await rarStore.options());
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/rars",
    requireAuthentication,
    requirePermissions("manage:rar"),
    async (request, response, next) => {
      try {
        const input = validateRarInput(request.body, true);
        if (!input) {
          response.status(400).json({ error: "All RAR fields are required and must be valid." });
          return;
        }
        const user = request.user as LdapProfile;
        response
          .status(201)
          .json(
            await rarStore.create(input, user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown")
          );
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/rars/:id",
    requireAuthentication,
    requirePermissions("manage:rar"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const input = validateRarInput(request.body);
        if (!id || !input) {
          response.status(400).json({ error: "A valid RAR and complete fields are required." });
          return;
        }
        const user = request.user as LdapProfile;
        const rar = await rarStore.update(
          id,
          input,
          user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown"
        );
        if (!rar) {
          response.status(404).json({ error: "RAR not found." });
          return;
        }
        response.json(rar);
      } catch (error) {
        next(error);
      }
    }
  );

  app.delete(
    "/api/rars/:id",
    requireAuthentication,
    requirePermissions("manage:rar"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid RAR is required." });
          return;
        }
        const applicantCount = await applicantStore.countByRar(id);
        if (applicantCount > 0) {
          response.status(409).json({
            error: `This RAR has ${applicantCount} applicant${applicantCount === 1 ? "" : "s"} attached and can't be deleted.`,
          });
          return;
        }
        const user = request.user as LdapProfile;
        if (!(await rarStore.remove(id, user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown"))) {
          response.status(404).json({ error: "RAR not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/workflow-options",
    requireAuthentication,
    requirePermissions("view:org"),
    async (_request, response, next) => {
      try {
        response.json(await applicantStore.workflowOptions());
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/rars/:rarId/final-assessment",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const rarId = parseId(request.params.rarId);
        if (!rarId) {
          response.status(400).json({ error: "A valid RAR is required." });
          return;
        }
        response.json({
          applicants: await applicantStore.finalAssessment(rarId),
        } satisfies FinalAssessmentResponse);
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/rars/:rarId/applicants",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const rarId = parseId(request.params.rarId);
        if (!rarId) {
          response.status(400).json({ error: "A valid RAR is required." });
          return;
        }
        response.json(await applicantStore.listByRar(rarId));
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/applicants",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (_request, response, next) => {
      try {
        response.json(await applicantStore.list());
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/applicants/:id",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const applicant = await applicantStore.get(id);
        if (!applicant) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        response.json(applicant);
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/applicants/:id/history",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const history = await applicantStore.history(id);
        if (history.length === 0) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        response.json(history);
      } catch (error) {
        next(error);
      }
    }
  );

  app.use(
    "/api/applicants",
    createOfferRoutes({
      store: options.offerStore ?? createOfferStore(),
      requireAuthentication,
      requirePermission: requirePermissions("manage:applicants"),
      username: adminUser,
    })
  );

  // Applicant commentary uses board authority, unlike panel-private interview evidence.
  // The store additionally enforces author-only edits/deletion, with no tier bypass.
  app.get(
    "/api/applicants/:id/notes",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        response.json(await applicantNoteStore.list(id));
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/applicants/:id/notes",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        const input = validateNoteInput(request.body);
        if (!id || !input) {
          response.status(400).json({ error: "A valid applicant and a note are required." });
          return;
        }
        const note = await applicantNoteStore.create(id, input.body, adminUser(request));
        if (!note) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        response.status(201).json(note);
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/applicant-notes/:id",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        const input = validateNoteInput(request.body);
        if (!id || !input) {
          response.status(400).json({ error: "A valid note and a new body are required." });
          return;
        }
        const result = await applicantNoteStore.update(id, input.body, adminUser(request));
        if (result.outcome === "not_found") {
          response.status(404).json({ error: "Note not found." });
          return;
        }
        if (result.outcome === "forbidden") {
          response.status(403).json({ error: "You can only edit a note you wrote." });
          return;
        }
        response.json(result.note);
      } catch (error) {
        next(error);
      }
    }
  );

  app.delete(
    "/api/applicant-notes/:id",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid note ID." });
          return;
        }
        const result = await applicantNoteStore.remove(id, adminUser(request));
        if (result.outcome === "not_found") {
          response.status(404).json({ error: "Note not found." });
          return;
        }
        if (result.outcome === "forbidden") {
          response.status(403).json({ error: "You can only delete a note you wrote." });
          return;
        }
        response.status(204).end();
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/rars/:rarId/applicants",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const rarId = parseId(request.params.rarId);
        const input = validateApplicantInput(request.body);
        if (!rarId || !input) {
          response.status(400).json({
            error: "A valid RAR and applicant information are required.",
          });
          return;
        }
        const user = request.user as LdapProfile;
        response
          .status(201)
          .json(
            await applicantStore.create(
              rarId,
              input,
              user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown"
            )
          );
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/applicants/:id",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const input = validateApplicantInput(request.body, false);
        if (!id || !input) {
          response.status(400).json({
            error: "A valid applicant and complete information are required.",
          });
          return;
        }
        const user = request.user as LdapProfile;
        const applicant = await applicantStore.update(
          id,
          input,
          user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown"
        );
        if (!applicant) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        response.json(applicant);
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/applicants/:id/workflow-state",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const workflowStateId =
          typeof (request.body as Record<string, unknown>)?.workflowStateId === "number"
            ? (request.body as Record<string, unknown>).workflowStateId
            : undefined;
        if (!id || !Number.isSafeInteger(workflowStateId) || (workflowStateId as number) < 1) {
          response.status(400).json({
            error: "A valid applicant and workflow state are required.",
          });
          return;
        }
        const user = request.user as LdapProfile;
        const applicant = await applicantStore.changeWorkflowState(
          id,
          workflowStateId as number,
          user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown"
        );
        if (applicant === undefined) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        response.json(applicant);
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/rars/:rarId/applicants/workflow-state",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const rarId = parseId(request.params.rarId);
        if (!rarId) {
          response.status(400).json({ error: "A valid RAR is required." });
          return;
        }
        const body = request.body as
          { applicantIds?: unknown; workflowStateId?: unknown } | undefined;
        const applicantIds = Array.isArray(body?.applicantIds)
          ? (body!.applicantIds as unknown[])
          : [];
        if (
          applicantIds.length === 0 ||
          !applicantIds.every((id) => Number.isSafeInteger(id) && (id as number) >= 1) ||
          !Number.isSafeInteger(body?.workflowStateId) ||
          (body!.workflowStateId as number) < 1
        ) {
          response
            .status(400)
            .json({ error: "A list of applicant IDs and a workflow state are required." });
          return;
        }
        const states = (await applicantStore.workflowOptions()).states;
        const workflowStateId = body!.workflowStateId as number;
        if (!states.some((state) => state.id === workflowStateId)) {
          response.status(400).json({ error: "The requested workflow state does not exist." });
          return;
        }
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown";
        const result = await applicantStore.changeWorkflowStateBulk(
          rarId,
          applicantIds as number[],
          workflowStateId,
          username
        );
        if (!result) {
          response.status(404).json({ error: "RAR not found." });
          return;
        }
        if (result.notOnRar.length > 0) {
          response.status(400).json({
            error: `${result.notOnRar.length} applicant${result.notOnRar.length === 1 ? " does" : "s do"} not belong to this RAR.`,
          });
          return;
        }
        response.json(await applicantStore.listByRar(rarId));
      } catch (error) {
        next(error);
      }
    }
  );

  app.delete(
    "/api/applicants/:id",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid applicant is required." });
          return;
        }
        const applicant = (await applicantStore.get(id)) as { workflowStateId: number } | undefined;
        if (!applicant) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        const state = (await applicantStore.workflowOptions()).states.find(
          (option) => option.id === applicant.workflowStateId
        );
        if (!state || state.section !== "entry") {
          response.status(409).json({
            error: "An applicant can only be deleted while they are in the New state.",
          });
          return;
        }
        const interviewCount = await interviewStore.countByApplicant(id);
        if (interviewCount > 0) {
          response.status(409).json({
            error: `This applicant has ${interviewCount} interview${interviewCount === 1 ? "" : "s"} and cannot be deleted.`,
          });
          return;
        }
        const user = request.user as LdapProfile;
        if (
          !(await applicantStore.remove(
            id,
            user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown"
          ))
        ) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/employee-search",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (request, response, next) => {
      try {
        const query = typeof request.query.query === "string" ? request.query.query.trim() : "";
        if (query.length < 2 || query.length > 100) {
          response.status(400).json({
            error: "Enter at least two characters to search employees.",
          });
          return;
        }
        response.json(await interviewStore.searchEmployees(query));
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/employees/discipline-lead-options",
    requireAuthentication,
    requirePermissions("manage:security"),
    async (_request, response, next) => {
      try {
        response.json(await employeeStore.listDisciplineLeadOptions());
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/employees",
    requireAuthentication,
    requirePermissions("manage:people"),
    async (_request, response, next) => {
      try {
        response.json(await employeeStore.list());
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/employee-options",
    requireAuthentication,
    requirePermissions("manage:people"),
    async (_request, response, next) => {
      try {
        response.json(await employeeStore.options());
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/employees",
    requireAuthentication,
    requirePermissions("manage:people"),
    async (request, response, next) => {
      try {
        const input = validateEmployeeInput(request.body);
        if (!input) {
          response.status(400).json({ error: "A valid first name and last name are required." });
          return;
        }
        const user = request.user as LdapProfile;
        response
          .status(201)
          .json(
            await employeeStore.create(
              input,
              user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown"
            )
          );
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/employees/:id/availability",
    requireAuthentication,
    requirePermissions("manage:people"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid employee ID." });
          return;
        }
        const availability = await availabilityStore.forEmployee(id);
        if (!availability) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        response.json(availability);
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/employees/:id",
    requireAuthentication,
    requirePermissions("manage:people"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const input = validateEmployeeInput(request.body);
        if (!id || !input) {
          response.status(400).json({
            error: "A valid employee and complete information are required.",
          });
          return;
        }
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown";
        const self = await employeeStore.findByNamecode(username);
        if (self && self.id === id) {
          response.status(403).json({ error: "You cannot edit your own employee record." });
          return;
        }
        // Managers may edit only user/roleless targets; privileged targets require admin.
        const target = await employeeStore.findById(id);
        const actorRole = (await roleForRequest(request)) ?? "user";
        if (target && !canEditEmployee(actorRole, target.securityRole)) {
          response.status(403).json({ error: "You do not have permission to edit this employee." });
          return;
        }
        const employee = await employeeStore.update(id, input, username);
        if (!employee) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        response.json(employee);
      } catch (error) {
        next(error);
      }
    }
  );

  // Permanent deletion requires separate authority from reversible employee edits.
  app.delete(
    "/api/employees/:id",
    requireAuthentication,
    requirePermissions("delete:people"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid employee is required." });
          return;
        }
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown";
        const self = await employeeStore.findByNamecode(username);
        if (self && self.id === id) {
          response.status(403).json({ error: "You cannot delete your own employee record." });
          return;
        }
        const result = await employeeStore.remove(id, username);
        if (result === "not_found") {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        if (result === "linked_applicant") {
          response.status(409).json({
            error: "This employee cannot be deleted while linked to an applicant.",
          });
          return;
        }
        if (result === "organisation_reference") {
          response.status(409).json({
            error:
              "This employee is referenced by reporting lines, RAR responsibility, department grants or notification custody. Resolve those references before deletion.",
          });
          return;
        }
        if (result === "panel_member") {
          response.status(409).json({
            error: "This employee cannot be deleted while referenced by an interview panel.",
          });
          return;
        }
        if (result === "note_author") {
          response.status(409).json({
            error: "This employee cannot be deleted while referenced as an applicant note author.",
          });
          return;
        }
        response.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/employees/:id/security-role",
    requireAuthentication,
    requirePermissions("manage:security"),
    async (request, response, next) => {
      try {
        const id = organisationPathId(request.params.id);
        const input = validateSecurityRoleInput(request.body);
        if (!input) {
          response.status(400).json({
            error:
              "Provide the expected current access and choose a valid base role and specialist scopes.",
          });
          return;
        }
        if (input.departmentScopes)
          await scopeReviewBinding.verify(request, id, input.departmentScopes.review);
        const employee = await employeeStore.setSecurityRole(
          id,
          input.securityRole,
          adminUser(request),
          input
        );
        if (!employee) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        response.json(employee);
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/employees/:id/disabled",
    requireAuthentication,
    requirePermissions("manage:people"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid employee ID." });
          return;
        }
        const disabled = (request.body as Record<string, unknown> | undefined)?.disabled;
        if (typeof disabled !== "boolean") {
          response.status(400).json({ error: "A disabled flag of true or false is required." });
          return;
        }
        const username = adminUser(request);
        const self = await employeeStore.findByNamecode(username);
        if (self && self.id === id) {
          response.status(403).json({ error: "You cannot change your own employee record." });
          return;
        }
        const target = await employeeStore.findById(id);
        const actorRole = (await roleForRequest(request)) ?? "user";
        if (target && !canEditEmployee(actorRole, target.securityRole)) {
          response
            .status(403)
            .json({ error: "You do not have permission to disable this employee." });
          return;
        }
        const updated = await employeeStore.setDisabled(id, disabled, username);
        if (!updated) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        response.json(updated);
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/employees/:id/history",
    requireAuthentication,
    requirePermissions("manage:people"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        if (!id) {
          response.status(400).json({ error: "A valid employee is required." });
          return;
        }
        const history = await employeeStore.history(id);
        if (!history) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        response.json(history);
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/interview-types",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (_request, response, next) => {
      try {
        response.json(await interviewStore.interviewTypes());
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/rars/:rarId/interviews",
    requireAuthentication,
    requirePermissions("manage:applicants"),
    async (request, response, next) => {
      try {
        const rarId = parseId(request.params.rarId);
        if (!rarId) {
          response.status(400).json({ error: "A valid RAR is required." });
          return;
        }
        response.json(
          (await interviewStore.listByRar(rarId)).map((interview) =>
            interviewSummaryScope(interview)
          )
        );
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/applicants/:id/interviews/:type",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const type = request.params.type;
        if (!id || (type !== "technical" && type !== "soft-skills")) {
          response.status(400).json({
            error: "A valid applicant and interview type are required.",
          });
          return;
        }
        const interview = await interviewStore.find(id, type);
        if (!interview) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json(interviewSummaryScope(interview));
      } catch (error) {
        next(error);
      }
    }
  );

  async function interviewDurationFor(typeName: string): Promise<number> {
    const types = await interviewStore.interviewTypes();
    return types.find((t) => t.name === typeName)?.durationMinutes ?? 60;
  }

  /** Composition uses employee job roles, never security tiers.
   * No configured requirements means no additional composition constraint. */
  async function compositionShortfall(
    typeName: string,
    panelMemberIds: number[]
  ): Promise<string | undefined> {
    const type = (await interviewStore.interviewTypes()).find((t) => t.name === typeName);
    if (!type || type.panelRequirements.length === 0) return undefined;
    const roleIds = await Promise.all(
      panelMemberIds.map(async (id) => (await employeeStore.findById(id))?.roleId ?? null)
    );
    const shortfalls = type.panelRequirements
      .filter(
        (requirement) =>
          roleIds.filter((roleId) => roleId === requirement.roleId).length < requirement.minCount
      )
      .map(
        (requirement) =>
          `${requirement.minCount} × ${requirement.roleName ?? `role #${requirement.roleId}`}`
      );
    if (shortfalls.length === 0) return undefined;
    return `This panel needs at least ${shortfalls.join(", ")}.`;
  }

  /** Shared create/update checks for booking windows, panel eligibility and conflicts. */
  type BookingGuardFailure = { status: number; error: string };

  async function checkBooking(
    input: InterviewInput,
    applicantId: number,
    typeName: string,
    durationMinutes: number,
    ignoreInterviewId?: number
  ): Promise<BookingGuardFailure | undefined> {
    // Parent visibility precedes every location/panel/identity detail. A guessed
    // hidden application must not become an employee-link eligibility oracle.
    if (!(await applicantStore.get(applicantId)))
      return { status: 404, error: "Applicant not found." };
    const location = (await rarStore.options()).locations.find((l) => l.id === input.locationId);
    if (!location) {
      return { status: 400, error: "A valid location is required." };
    }
    const room = location.rooms.find((r) => r.id === input.roomId);
    if (!room) {
      return { status: 400, error: `Choose a room at ${location.name}.` };
    }
    const window = checkBookingWindow(input.scheduledAt, durationMinutes, {
      timeZone: location.timeZone,
      opensAt: location.opensAt,
      closesAt: location.closesAt,
    });
    if (!window.ok) {
      return {
        status: 400,
        error: `That time is not available at ${location.name}: ${window.reason}`,
      };
    }

    // Who may sit on the panel: the applicant and applicants cannot.
    const eligibility = await interviewStore.panelEligibility({
      applicantId,
      panelMemberIds: input.panelMemberIds,
    });
    if (eligibility.missing.length > 0) {
      return { status: 400, error: "Select existing employees for every panel member." };
    }
    if (eligibility.candidate.length > 0) {
      return { status: 400, error: "An applicant cannot sit on their own interview panel." };
    }
    if (eligibility.applicants.length > 0) {
      const names = await interviewerNames(eligibility.applicants);
      return {
        status: 400,
        error: `Panel members must be employees, not applicants: ${names.join(", ")}.`,
      };
    }

    const shortfall = await compositionShortfall(typeName, input.panelMemberIds);
    if (shortfall) {
      return { status: 400, error: shortfall };
    }

    const conflicts = await interviewStore.findConflicts({
      applicantId,
      start: new Date(input.scheduledAt),
      durationMinutes,
      panelMemberIds: input.panelMemberIds,
      roomId: input.roomId,
      ignoreInterviewId,
    });
    if (conflicts.applicantBooked) {
      return {
        status: 409,
        error: "This applicant already has another interview at that time.",
      };
    }
    if (conflicts.panel.length > 0) {
      const names = await interviewerNames(conflicts.panel.map((c) => c.employeeId));
      return {
        status: 409,
        error: `Already booked at that time: ${names.join(", ")}. Pick another slot or another panel.`,
      };
    }
    if (conflicts.room) {
      return {
        status: 409,
        error: `Room ${room.name} is already booked at that time. Pick another room or another slot.`,
      };
    }
    return undefined;
  }

  /** Soft warnings require a 409/retry with acknowledgeWarnings, not a hard refusal.
   * No nominated week means unconstrained, not unavailable. */
  async function bookingWarnings(
    input: InterviewInput,
    applicantId: number,
    typeName: string,
    durationMinutes: number
  ): Promise<string[]> {
    const warnings: string[] = [];
    const start = new Date(input.scheduledAt);
    const outside: number[] = [];
    for (const employeeId of input.panelMemberIds) {
      const availability = await availabilityStore.forEmployee(employeeId);
      if (!availability) continue;
      const zone = availability.timeZone ?? DEFAULT_TIME_ZONE;
      if (!insideAvailability(start, durationMinutes, availability.slots, zone)) {
        outside.push(employeeId);
      }
    }
    if (outside.length > 0) {
      const names = await interviewerNames(outside);
      warnings.push(`${names.join(", ")} will be working outside their nominated availability.`);
    }

    if (input.panelMemberIds.length < MIN_PANEL_SIZE) {
      warnings.push(
        "This round would run with a single panellist - a panel of one gives no cross-check."
      );
    }

    if (typeName === "soft-skills") {
      const technical = await interviewStore.find(applicantId, "technical");
      const repeated =
        technical?.panelMembers.filter((member) => input.panelMemberIds.includes(member.id)) ?? [];
      if (repeated.length > 0) {
        const names = await interviewerNames(repeated.map((member) => member.id));
        warnings.push(
          `${names.join(", ")} also sat on this applicant's technical panel - the soft-skills round is usually a different panel.`
        );
      }
    }
    return warnings;
  }

  function acknowledgedWarnings(request: express.Request): boolean {
    return (request.body as Record<string, unknown> | undefined)?.acknowledgeWarnings === true;
  }

  /** Resolve only the requested names, not the whole employee directory. */
  async function interviewerNames(employeeIds: number[]): Promise<string[]> {
    return Promise.all(
      employeeIds.map(async (id) => {
        const employee = await employeeStore.findById(id);
        return employee ? `${employee.firstName} ${employee.lastName}` : `employee #${id}`;
      })
    );
  }

  /** Suggestions book nothing; the caller must confirm through the booking route. */
  app.get(
    "/api/applicants/:id/interviews/:type/suggestions",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const type = request.params.type;
        if (type !== "technical" && type !== "soft-skills") {
          response.status(400).json({ error: "Unknown interview type." });
          return;
        }
        const locationId =
          typeof request.query.locationId === "string"
            ? parseId(request.query.locationId)
            : undefined;
        if (!locationId) {
          response.status(400).json({ error: "A location is required to search for slots." });
          return;
        }
        const requestedDays =
          typeof request.query.days === "string" ? Number(request.query.days) : NaN;
        const days = Number.isSafeInteger(requestedDays)
          ? Math.min(Math.max(requestedDays, 1), MAX_SUGGESTION_DAYS)
          : DEFAULT_SUGGESTION_DAYS;

        // Pins narrow the search, never bypass the booking window or room rules.
        const location = (await rarStore.options()).locations.find(
          (option) => option.id === locationId
        );
        if (!location) {
          response.status(400).json({ error: "A valid location is required." });
          return;
        }
        let pinnedRoomId: number | undefined;
        if (typeof request.query.pinnedRoomId === "string") {
          pinnedRoomId = parseId(request.query.pinnedRoomId);
          if (!pinnedRoomId || !location.rooms.some((room) => room.id === pinnedRoomId)) {
            response.status(400).json({ error: `Choose a room at ${location.name}.` });
            return;
          }
        }
        let pinnedStart: Date | undefined;
        if (typeof request.query.pinnedStart === "string") {
          const parsed = new Date(request.query.pinnedStart);
          if (Number.isNaN(parsed.getTime())) {
            response.status(400).json({ error: "That is not a valid date and time." });
            return;
          }
          const window = checkBookingWindow(parsed, await interviewDurationFor(type), {
            timeZone: location.timeZone,
            opensAt: location.opensAt,
            closesAt: location.closesAt,
          });
          if (!window.ok) {
            response.status(400).json({
              error: `That time is not available at ${location.name}: ${window.reason}`,
            });
            return;
          }
          pinnedStart = parsed;
        }

        const suggestions = await suggestionStore.suggest({
          applicantId: id,
          typeName: type,
          locationId,
          days,
          now: new Date(),
          pinnedStart,
          pinnedRoomId,
        });
        if (!suggestions) {
          response.status(404).json({ error: "Applicant or location not found." });
          return;
        }
        response.json(suggestions);
      } catch (error) {
        next(error);
      }
    }
  );

  /** Read-only availability; selecting a block still requires the booking route. */
  app.get(
    "/api/applicants/:id/interviews/:type/availability-calendar",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const type = request.params.type;
        if (type !== "technical" && type !== "soft-skills") {
          response.status(400).json({ error: "Unknown interview type." });
          return;
        }
        const locationId =
          typeof request.query.locationId === "string"
            ? parseId(request.query.locationId)
            : undefined;
        if (!locationId) {
          response.status(400).json({ error: "A location is required to show availability." });
          return;
        }
        // The store maps any date to Monday; omission selects the location's current week.
        let weekOf: string | undefined;
        if (typeof request.query.weekOf === "string") {
          const value = request.query.weekOf.trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
            response.status(400).json({ error: "That is not a valid week." });
            return;
          }
          weekOf = value;
        }
        const calendar = await suggestionStore.availabilityWeek({
          applicantId: id,
          typeName: type,
          locationId,
          weekOf,
          now: new Date(),
        });
        if (!calendar) {
          response.status(404).json({ error: "Applicant or location not found." });
          return;
        }
        response.json(calendar);
      } catch (error) {
        next(error);
      }
    }
  );

  /** Cancellation removes the booking and its dependent records, not the application.
   * Its workflow stage is unchanged so it can be rebooked, not rejected. */
  app.delete(
    "/api/applicants/:id/interviews/:type",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const type = request.params.type;
        if (type !== "technical" && type !== "soft-skills") {
          response.status(400).json({ error: "Unknown interview type." });
          return;
        }
        const result = await interviewStore.cancel(id, type, adminUser(request));
        if (result === "not_found") {
          response.status(404).json({ error: "No interview is scheduled for this applicant." });
          return;
        }
        if (result === "published") {
          response.status(409).json({
            error:
              "This interview cannot be cancelled because a panel member has already published their notes.",
          });
          return;
        }
        if (result === "decided") {
          response.status(409).json({
            error:
              "This interview cannot be cancelled because a decision has already been recorded for it.",
          });
          return;
        }
        response.json({ cancelled: true });
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/applicants/:id/interviews/:type",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const type = request.params.type;
        const input = validateInterviewInput(request.body);
        if (!id || (type !== "technical" && type !== "soft-skills") || !input) {
          response.status(400).json({
            error: "Valid interview details and one to nine panel members are required.",
          });
          return;
        }
        const existing = await interviewStore.find(id, type);
        if (existing && (await interviewStore.hasPublishedNotes(existing.id))) {
          response.status(409).json({
            error:
              "This interview cannot be rescheduled because panel members have already published their notes.",
          });
          return;
        }
        const durationMinutes = await interviewDurationFor(type);
        const failure = await checkBooking(input, id, type, durationMinutes);
        if (failure) {
          response.status(failure.status).json({ error: failure.error });
          return;
        }
        const warnings = await bookingWarnings(input, id, type, durationMinutes);
        if (warnings.length > 0 && !acknowledgedWarnings(request)) {
          response.status(409).json({ error: warnings.join(" "), warnings });
          return;
        }
        const interview = await interviewStore.create(id, type, input, adminUser(request));
        if (!interview) {
          response.status(404).json({ error: "Applicant not found." });
          return;
        }
        response.status(201).json(interviewSummaryScope(interview));
      } catch (error) {
        next(error);
      }
    }
  );

  app.patch(
    "/api/applicants/:id/interviews/:type",
    requireAuthentication,
    requirePermissions("manage:interviews"),
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const type = request.params.type;
        const input = validateInterviewInput(request.body);
        if (!id || (type !== "technical" && type !== "soft-skills") || !input) {
          response.status(400).json({
            error: "Valid interview details and one to nine panel members are required.",
          });
          return;
        }
        // Freeze published interviews so panel/schedule changes cannot drop published state.
        const existing = await interviewStore.find(id, type);
        if (existing && (await interviewStore.hasPublishedNotes(existing.id))) {
          response.status(409).json({
            error: "This interview is locked because a panel member has published their notes.",
          });
          return;
        }
        const existingInterview = await interviewStore.find(id, type);
        const durationMinutes = await interviewDurationFor(type);
        const failure = await checkBooking(input, id, type, durationMinutes, existingInterview?.id);
        if (failure) {
          response.status(failure.status).json({ error: failure.error });
          return;
        }
        const warnings = await bookingWarnings(input, id, type, durationMinutes);
        if (warnings.length > 0 && !acknowledgedWarnings(request)) {
          response.status(409).json({ error: warnings.join(" "), warnings });
          return;
        }
        const interview = await interviewStore.update(id, type, input, adminUser(request));
        if (!interview) {
          const current = await interviewStore.find(id, type);
          if (current && (await interviewStore.hasPublishedNotes(current.id))) {
            response.status(409).json({
              error: "This interview is locked because a panel member has published their notes.",
            });
            return;
          }
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json(interviewSummaryScope(interview));
      } catch (error) {
        next(error);
      }
    }
  );

  app.get("/api/interviews", requireAuthentication, async (request, response, next) => {
    try {
      const user = request.user as LdapProfile;
      const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
      const employee = await employeeStore.findByNamecode(username);
      if (!employee) {
        response.status(404).json({ error: "Employee not found." });
        return;
      }
      // Scheduling-list access never grants access to panel-private interview details.
      const role = await roleForRequest(request);
      if (!hasPermission(role, "view:org")) {
        response.status(403).json({ error: "App access is required." });
        return;
      }
      const interviews = (await requestHasPermission(request, "manage:interviews"))
        ? await interviewStore.listAll()
        : await interviewStore.listByPanelMember(employee.id);
      const sorted = interviews.sort((a, b) => {
        return new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime();
      });
      response.json(sorted.map((interview) => interviewSummaryScope(interview)));
    } catch (error) {
      next(error);
    }
  });

  app.get(
    "/api/interviews/:id/calendar",
    requireAuthentication,
    async (request, response, next) => {
      response.set("Cache-Control", "no-store");
      try {
        const rawId = request.params.id;
        const id =
          typeof rawId === "string" && /^[1-9][0-9]*$/.test(rawId) ? parseId(rawId) : undefined;
        if (!id) {
          response.status(400).json({ error: "Invalid interview ID." });
          return;
        }
        const role = await roleForRequest(request);
        if (!hasPermission(role, "view:capability")) {
          response.status(403).json({ error: "App access is required." });
          return;
        }
        const username = adminUser(request);
        const employee = await employeeStore.findByNamecode(username);
        if (
          !employee ||
          (!(await requestHasPermission(request, "manage:interviews")) &&
            !(await interviewStore.panelMemberIdFor(id, employee.id)))
        ) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        const booking = await interviewCalendarStore.get(id, username);
        if (!booking) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json(booking);
      } catch (error) {
        next(error);
      }
    }
  );

  app.get(
    "/api/me/work-email",
    requireAuthentication,
    requirePermissions("view:capability"),
    async (request, response, next) => {
      response.set("Cache-Control", "no-store");
      try {
        const contact = await interviewCalendarStore.workEmail(adminUser(request));
        if (!contact) {
          response.status(404).json({ error: "Active employee not found." });
          return;
        }
        response.json(contact);
      } catch (error) {
        next(error);
      }
    }
  );

  app.get("/api/interviews/:id", requireAuthentication, async (request, response, next) => {
    try {
      const id = parseId(request.params.id);
      if (!id) {
        response.status(400).json({ error: "Invalid interview ID." });
        return;
      }
      const user = request.user as LdapProfile;
      const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
      const employee = await employeeStore.findByNamecode(username);
      if (!employee) {
        response.status(404).json({ error: "Employee not found." });
        return;
      }
      const interviews = await interviewStore.listByPanelMember(employee.id);
      const interview = interviews.find((i) => i.id === id);
      if (!interview) {
        response.status(404).json({ error: "Interview not found." });
        return;
      }
      response.json(interviewSummaryScope(interview, employee.id));
    } catch (error) {
      next(error);
    }
  });
  app.get(
    "/api/interviews/:id/questions",
    requireAuthentication,
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid interview ID." });
          return;
        }
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
        const employee = await employeeStore.findByNamecode(username);
        if (!employee) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        const panelMemberId = await interviewStore.panelMemberIdFor(id, employee.id);
        if (!panelMemberId) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json(await interviewStore.listQuestionsForInterview(id, panelMemberId));
      } catch (error) {
        next(error);
      }
    }
  );
  app.post(
    "/api/interviews/:id/questions",
    requireAuthentication,
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid interview ID." });
          return;
        }
        const answer = validateQuestionAnswer(request.body);
        if (answer === undefined) {
          response.status(400).json({ error: "A valid question answer is required." });
          return;
        }
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
        const employee = await employeeStore.findByNamecode(username);
        if (!employee) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        const panelMemberId = await interviewStore.panelMemberIdFor(id, employee.id);
        if (!panelMemberId) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        if (await interviewStore.isNotesPublished(id, employee.id)) {
          response.status(409).json({
            error: "Your interview notes have been published and can no longer be modified.",
          });
          return;
        }
        const result = await interviewStore.upsertQuestionAnswer(
          panelMemberId,
          answer.questionId,
          // Skipped questions cannot contribute a performance rating.
          {
            notes: answer.notes,
            rating: answer.skipped ? null : answer.rating,
            skipped: answer.skipped,
          },
          adminUser(request)
        );
        if (result === "published") {
          response.status(409).json({
            error: "Your interview notes have been published and can no longer be modified.",
          });
          return;
        }
        if (result === "not_found") {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        if (result === "question_not_in_interview") {
          response.status(400).json({ error: "This question is not part of the interview." });
          return;
        }
        if (result !== "saved") throw new Error("Unexpected answer write result");
        response.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  app.post(
    "/api/interviews/:id/final-summary",
    requireAuthentication,
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid interview ID." });
          return;
        }
        const body = request.body as { summary?: unknown } | undefined;
        const summary = body?.summary;
        // Only explicit null clears the summary; omission is invalid.
        if (summary !== null) {
          if (typeof summary !== "string" || summary.trim().length < 1 || summary.length > 5000) {
            response.status(400).json({ error: "A summary of 1 to 5000 characters is required." });
            return;
          }
        }
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
        const employee = await employeeStore.findByNamecode(username);
        if (!employee) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        const panelMemberId = await interviewStore.panelMemberIdFor(id, employee.id);
        if (!panelMemberId) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        if (await interviewStore.isNotesPublished(id, employee.id)) {
          response.status(409).json({
            error: "Your interview notes have been published and can no longer be modified.",
          });
          return;
        }
        const saved = await interviewStore.updateFinalSummary(
          id,
          employee.id,
          summary === null ? null : (summary as string).trim(),
          adminUser(request)
        );
        if (!saved) {
          if (await interviewStore.isNotesPublished(id, employee.id)) {
            response.status(409).json({
              error: "Your interview notes have been published and can no longer be modified.",
            });
            return;
          }
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  app.post(
    "/api/interviews/:id/publish-notes",
    requireAuthentication,
    async (request, response, next) => {
      try {
        const id = parseId(request.params.id);
        if (!id) {
          response.status(400).json({ error: "Invalid interview ID." });
          return;
        }
        const body = request.body as { summary?: unknown } | undefined;
        const summary = body?.summary;
        // Explicit null publishes without a summary; omission is invalid.
        if (summary !== null) {
          if (typeof summary !== "string" || summary.trim().length < 1 || summary.length > 5000) {
            response.status(400).json({ error: "A summary of 1 to 5000 characters is required." });
            return;
          }
        }
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
        const employee = await employeeStore.findByNamecode(username);
        if (!employee) {
          response.status(404).json({ error: "Employee not found." });
          return;
        }
        const interviews = await interviewStore.listByPanelMember(employee.id);
        if (!interviews.some((i) => i.id === id)) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        if (await interviewStore.isNotesPublished(id, employee.id)) {
          response.status(409).json({ error: "Your interview notes have already been published." });
          return;
        }
        const saved = await interviewStore.publishNotes(
          id,
          employee.id,
          summary === null ? null : (summary as string).trim(),
          adminUser(request)
        );
        if (!saved) {
          if (await interviewStore.isNotesPublished(id, employee.id)) {
            response
              .status(409)
              .json({ error: "Your interview notes have already been published." });
            return;
          }
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  // Shared stages define review transitions. Review decisions require manager/admin
  // authority, unlike manage:interviews, which also permits recruiters.
  const reviewStageFor = (value: unknown) =>
    isInterviewReviewType(value) ? interviewReviewStages[value] : undefined;

  app.get(
    "/api/applicants/:applicantId/interview-review/:type",
    requireAuthentication,
    requirePermissions("manage:review-decisions"),
    async (request, response, next) => {
      try {
        const stage = reviewStageFor(request.params.type);
        if (!stage) {
          response.status(400).json({ error: "Unknown interview review type." });
          return;
        }
        const applicantId = parseId(request.params.applicantId);
        if (!applicantId) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const review = await reviewStore.get(applicantId, stage.type);
        if (!review) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json(review);
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/applicants/:applicantId/interview-review/:type/force-review",
    requireAuthentication,
    requirePermissions("manage:review-decisions"),
    async (request, response, next) => {
      try {
        const stage = reviewStageFor(request.params.type);
        if (!stage) {
          response.status(400).json({ error: "Unknown interview review type." });
          return;
        }
        const applicantId = parseId(request.params.applicantId);
        if (!applicantId) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const body = request.body as Record<string, unknown> | undefined;
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).some((key) => key !== "reason") ||
          typeof body.reason !== "string" ||
          body.reason.trim().length < 1 ||
          body.reason.length > 5000
        ) {
          response.status(400).json({ error: "A reason of 1 to 5000 characters is required." });
          return;
        }
        // The store freshly checks scope, stage, current panel and decision under
        // the lifecycle guard. No caller-supplied actor or submission state is accepted.
        const review = await reviewStore.forceReview(
          applicantId,
          stage.type,
          body.reason.trim(),
          adminUser(request)
        );
        if (!review) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        response.json(review);
      } catch (error) {
        next(error);
      }
    }
  );

  app.post(
    "/api/applicants/:applicantId/interview-review/:type/decision",
    requireAuthentication,
    requirePermissions("manage:review-decisions"),
    async (request, response, next) => {
      try {
        const stage = reviewStageFor(request.params.type);
        if (!stage) {
          response.status(400).json({ error: "Unknown interview review type." });
          return;
        }
        const applicantId = parseId(request.params.applicantId);
        if (!applicantId) {
          response.status(400).json({ error: "Invalid applicant ID." });
          return;
        }
        const body = request.body as { decision?: unknown; note?: unknown } | undefined;

        const decision = body?.decision;
        if (decision !== "proceed" && decision !== "not_proceed") {
          response
            .status(400)
            .json({ error: 'A decision of "proceed" or "not_proceed" is required.' });
          return;
        }

        let note: string | null = null;
        if (body?.note !== undefined && body.note !== null) {
          if (
            typeof body.note !== "string" ||
            body.note.trim().length < 1 ||
            body.note.length > 5000
          ) {
            response.status(400).json({ error: "A note of 1 to 5000 characters is required." });
            return;
          }
          note = body.note.trim();
        }

        const existingReview = await reviewStore.get(applicantId, stage.type);
        if (!existingReview) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }
        const interviewId = existingReview.interview.id;

        // Terminal-decision refusal takes precedence over the publication check.
        if (await reviewStore.getDecision(interviewId)) {
          response.status(409).json({
            error: `This ${stage.interviewLabel.toLowerCase()} already has a decision and cannot be changed.`,
          });
          return;
        }

        // Require real publication or a persisted scoped override, never caller flags.
        if (
          existingReview.panelSize === 0 ||
          (!existingReview.allSubmitted && !existingReview.reviewOverride)
        ) {
          response.status(409).json({
            error:
              "A decision can only be made after all panel members have submitted their ratings and notes.",
          });
          return;
        }

        // The store rechecks authority/state and atomically records decision, move and audit.
        const user = request.user as LdapProfile;
        const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "unknown";
        const decided = await reviewStore.recordDecision(
          applicantId,
          stage.type,
          { decision, note },
          username
        );
        if (!decided) {
          response.status(404).json({ error: "Interview not found." });
          return;
        }

        response.json(decided);
      } catch (error) {
        next(error);
      }
    }
  );

  // No single permission gates Home: the store filters each action by current authority.
  app.get("/api/home-actions", requireAuthentication, async (request, response, next) => {
    try {
      const context = parseHomeActionQuery(request.originalUrl);
      const user = request.user as LdapProfile;
      const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
      const employee = await employeeStore.findByNamecode(username);
      if (!employee) {
        response.status(404).json({ error: "Employee not found." });
        return;
      }
      const role = await roleForRequest(request);
      response.json(await homeActionStore.compute(employee.id, role ?? null, undefined, context));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/home-actions/:id/items", requireAuthentication, async (request, response, next) => {
    try {
      const context = parseHomeActionQuery(request.originalUrl);
      const user = request.user as LdapProfile;
      const username = user.uid ?? user.sAMAccountName ?? user.cn ?? "";
      const employee = await employeeStore.findByNamecode(username);
      if (!employee) {
        response.status(404).json({ error: "Employee not found." });
        return;
      }
      const role = await roleForRequest(request);
      const id = String(request.params.id);
      if (!canRoleSeeAction(role, id)) {
        response.status(403).json({ error: "You are not permitted to view this list." });
        return;
      }
      response.json(await homeActionStore.items(id, employee.id, undefined, context));
    } catch (error) {
      next(error);
    }
  });

  // Reporting authority is separate from applicant writes or panel membership.
  // One instant anchors every figure in the response.
  app.get(
    "/api/reports/pipeline",
    requireAuthentication,
    requirePermissions("view:reports"),
    async (_request, response, next) => {
      try {
        response.json(await reportStore.pipeline(new Date()));
      } catch (error) {
        next(error);
      }
    }
  );

  app.post("/api/auth/logout", (request, response) => {
    // revokeSession forgets the original SID synchronously, before Passport can
    // regenerate it. Best-effort SQL must never delay destroying the login.
    const reportCleanupFailure = () => {
      try {
        console.warn(
          "Desktop notification cleanup failed; the signed-out session cannot receive notifications."
        );
      } catch {
        // Diagnostics cannot prevent sign-out or create an unhandled rejection.
      }
    };
    try {
      void options.push?.revokeSession(request.sessionID).catch(reportCleanupFailure);
    } catch {
      reportCleanupFailure();
    }
    request.logout((error) => {
      if (error) {
        response.status(500).json({ error: "Unable to log out." });
        return;
      }
      request.session.destroy((sessionError) => {
        if (sessionError) {
          response.status(500).json({ error: "Unable to log out." });
          return;
        }
        response.status(204).send();
      });
    });
  });

  // Serve the built SPA when available; development may use Vite separately.
  const clientDir = fileURLToPath(new URL("../../../client/dist", import.meta.url));
  if (existsSync(clientDir)) {
    app.use(
      express.static(clientDir, {
        setHeaders(response, file) {
          const name = basename(file);
          if (name === "sw.js" || name === "manifest.webmanifest") {
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Content-Type-Options", "nosniff");
            if (name === "sw.js") response.setHeader("Service-Worker-Allowed", "/");
          }
        },
      })
    );
    // Client routes receive the app shell; API routes must not fall through to it.
    app.get(/^(?!\/api(?:\/|$)).*/i, (_request, response) =>
      response.sendFile("index.html", { root: clientDir })
    );
  }

  app.use(
    (
      error: unknown,
      request: express.Request,
      response: express.Response,
      _next: express.NextFunction
    ) => {
      if (error instanceof InterviewBookingError) {
        response.status(error.status).json({
          error: error.message,
          code: error.code,
          ...(error.conflicts ? { conflicts: error.conflicts } : {}),
        });
        return;
      }
      // Parser errors retain the raw body, which may contain passwords or private
      // evidence. Handle them before service errors and never log the object.
      const parserType =
        error && typeof error === "object" && "type" in error ? error.type : undefined;
      const graduateRequest = /^\/api\/graduates(?:\/|$)/i.test(request.path);
      const capabilityRequest =
        request.path === "/api/capability" ||
        request.path.startsWith("/api/capability/") ||
        request.path.toLowerCase().startsWith("/api/data-transfer/historical/");
      if (
        typeof parserType === "string" &&
        [
          "entity.parse.failed",
          "entity.too.large",
          "request.aborted",
          "request.size.invalid",
          "encoding.unsupported",
          "charset.unsupported",
        ].includes(parserType)
      ) {
        const status =
          parserType === "entity.too.large" ? 413 : parserType.endsWith(".unsupported") ? 415 : 400;
        response.status(status).json(
          capabilityRequest
            ? {
                error:
                  status === 413 ? "Capability input is too large" : "Invalid capability input",
                code: status === 413 ? "input_too_large" : "invalid_input",
              }
            : {
                error:
                  status === 413
                    ? "Request input is too large."
                    : status === 415
                      ? "Unsupported input encoding."
                      : "Invalid request input.",
              }
        );
        return;
      }
      if (error instanceof CapabilityError) {
        response.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      if (graduateRequest) {
        // SQL driver errors can contain private comments as bound values.
        console.error("Graduate request failed");
        response.status(500).json({
          error: "Unable to complete the graduate request.",
          code: "graduate_unavailable",
        });
        return;
      }
      if (capabilityRequest) {
        const status =
          error && typeof error === "object" && "status" in error ? error.status : undefined;
        if (status === 400) {
          response.status(400).json({ error: "Invalid capability input", code: "invalid_input" });
        } else if (status === 413) {
          response
            .status(413)
            .json({ error: "Capability input is too large", code: "input_too_large" });
        } else {
          // Storage errors may include submitted values. Never log their SQL/body.
          console.error("Capability request failed");
          response.status(500).json({
            error: "Unable to complete the request. Please try again later.",
            code: "capability_unavailable",
          });
        }
        return;
      }
      if (error instanceof ApplicantIdentityError) {
        response.status(error.status).json({ error: error.message });
        return;
      }
      if (request.path === "/api/auth/login") {
        console.error("Authentication service error");
        response.status(503).json({
          error: "Directory service unavailable. Please try again later.",
        });
        return;
      }
      console.error("Application request failed");
      response.status(500).json({
        error: "Unable to complete the request. Please try again later.",
      });
    }
  );
  return app;
}

function parseId(value: string | string[]): number | undefined {
  if (Array.isArray(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

function validateLocationHours(value: unknown): LocationHoursInput | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  const timeZone = normalizeTimeZone(input.timeZone);
  if (!timeZone) return;
  const opens = normalizeClockTime(input.opensAt);
  const closes = normalizeClockTime(input.closesAt);
  if (!opens || !closes) return;
  const toMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  if (toMinutes(opens) >= toMinutes(closes)) return;
  return { timeZone, opensAt: opens, closesAt: closes };
}

function normalizeTimeZone(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > 64) return undefined;
  const zone = value.trim();
  if (zone.length === 0) return null;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
  } catch {
    return undefined;
  }
  return zone;
}

/** Preserve the shared validation reason and canonical HH:MM:SS times for the
 * unique (employee, weekday, startTime) index. */
function validateAvailabilityInput(
  value: unknown
): { input: AvailabilityInput } | { error: string } {
  if (!value || typeof value !== "object") return { error: "Availability must be an object." };
  const body = value as Record<string, unknown>;
  if (!Array.isArray(body.slots)) return { error: "Availability must include a list of slots." };
  const slots: AvailabilitySlotInput[] = [];
  for (const raw of body.slots) {
    if (!raw || typeof raw !== "object") return { error: "Each slot must be an object." };
    const slot = raw as Record<string, unknown>;
    const startTime = normalizeClockTime(slot.startTime);
    const endTime = normalizeClockTime(slot.endTime);
    if (!startTime || !endTime) {
      return { error: "Slot times must be valid clock times (HH:MM)." };
    }
    slots.push({
      weekday: Number(slot.weekday),
      startTime,
      endTime,
    });
  }
  const problem = weeklySlotsError(slots);
  if (problem) return { error: problem };
  return { input: { slots } };
}

function validateRoomInput(value: unknown): RoomInput | undefined {
  if (!value || typeof value !== "object") return;
  const name = (value as Record<string, unknown>).name;
  if (typeof name !== "string") return;
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 100) return;
  return { name: trimmed };
}

/** roleId identifies a job role, never a security tier. */
function validatePanelRequirementInput(value: unknown): PanelRequirementInput | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (!Number.isSafeInteger(input.roleId) || (input.roleId as number) < 1) return;
  if (
    !Number.isInteger(input.minCount) ||
    (input.minCount as number) < 1 ||
    (input.minCount as number) > 20
  )
    return;
  return { roleId: input.roleId as number, minCount: input.minCount as number };
}

function normalizeClockTime(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return;
  return `${String(hours).padStart(2, "0")}:${match[2]}:${match[3] ?? "00"}`;
}

function validateNameInput(value: unknown): { name: string } | undefined {
  if (!value || typeof value !== "object") return;
  const name = (value as Record<string, unknown>).name;
  if (typeof name !== "string" || name.trim().length < 1 || name.length > 150) return;
  return { name: name.trim() };
}

function validateTeamInput(value: unknown): { name: string; orgUnitId?: number } | undefined {
  const named = validateNameInput(value);
  if (!named || !value || typeof value !== "object") return;
  const unit = (value as Record<string, unknown>).orgUnitId;
  if (unit !== undefined && (!Number.isSafeInteger(unit) || (unit as number) < 1)) return;
  return { ...named, ...(unit !== undefined ? { orgUnitId: unit as number } : {}) };
}

function validateRoleInput(value: unknown) {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (
    typeof input.name !== "string" ||
    input.name.trim().length < 1 ||
    input.name.length > 100 ||
    typeof input.title !== "string" ||
    input.title.trim().length < 1 ||
    input.title.length > 200 ||
    typeof input.payBandId !== "number" ||
    !Number.isSafeInteger(input.payBandId) ||
    input.payBandId < 1 ||
    typeof input.competencyId !== "number" ||
    !Number.isSafeInteger(input.competencyId) ||
    input.competencyId < 1
  )
    return;
  return {
    name: input.name.trim(),
    title: input.title.trim(),
    payBandId: input.payBandId,
    competencyId: input.competencyId,
  };
}

function validateStatusInput(value: unknown) {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (
    typeof input.name !== "string" ||
    input.name.trim().length < 1 ||
    input.name.length > 100 ||
    !Number.isSafeInteger(input.sortOrder) ||
    (input.sortOrder as number) < 0 ||
    (input.sortOrder as number) > 100000
  )
    return;
  const stage = (
    input.stage === "start" || input.stage === "in_progress" || input.stage === "end"
      ? input.stage
      : "in_progress"
  ) as RarStatusStage;
  if (
    input.color !== undefined &&
    (typeof input.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(input.color))
  )
    return;
  // Omitted colours use the DB default on create and preserve the value on
  // update, so an older client cannot silently reset an administrator's choice.
  return {
    name: input.name.trim(),
    sortOrder: input.sortOrder as number,
    stage,
    ...(input.color !== undefined ? { color: input.color as string } : {}),
  };
}

function validateNoteInput(value: unknown): ApplicantNoteInput | undefined {
  if (!value || typeof value !== "object") return;
  const body = (value as Record<string, unknown>).body;
  if (typeof body !== "string") return;
  const trimmed = body.trim();
  if (trimmed.length < 1 || trimmed.length > APPLICANT_NOTE_MAX_LENGTH) return;
  return { body: trimmed };
}

function validateApplicantInput(
  value: unknown,
  allowApplicantId = true
): ApplicantInput | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (
    Object.hasOwn(input, "applicantProfileId") &&
    (!allowApplicantId ||
      !Number.isSafeInteger(input.applicantProfileId) ||
      (input.applicantProfileId as number) < 1)
  )
    return;
  const clearanceRequiresLevel =
    input.defenceClearance === "Previously Held" || input.defenceClearance === "Yes";
  if (
    typeof input.firstName !== "string" ||
    input.firstName.trim().length < 1 ||
    input.firstName.length > 100 ||
    typeof input.lastName !== "string" ||
    input.lastName.trim().length < 1 ||
    input.lastName.length > 100 ||
    typeof input.currentOrganisation !== "string" ||
    input.currentOrganisation.trim().length < 1 ||
    input.currentOrganisation.length > 200 ||
    typeof input.currentRole !== "string" ||
    input.currentRole.trim().length < 1 ||
    input.currentRole.length > 200 ||
    typeof input.education !== "string" ||
    input.education.trim().length < 1 ||
    !["No/None Stated", "Previously Held", "Yes"].includes(input.defenceClearance as string) ||
    (clearanceRequiresLevel &&
      !["Baseline", "NV1", "NV2", "PV"].includes(input.clearanceHeld as string)) ||
    (!clearanceRequiresLevel && input.clearanceHeld !== null) ||
    typeof input.itarEligible !== "boolean" ||
    !["None", "Some", "Experienced"].includes(input.defenceExperience as string) ||
    !["no", "low", "medium", "high"].includes(input.suitability as string)
  )
    return;
  return {
    ...(input.applicantProfileId !== undefined
      ? { applicantProfileId: input.applicantProfileId as number }
      : {}),
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    currentOrganisation: input.currentOrganisation.trim(),
    currentRole: input.currentRole.trim(),
    education: input.education.trim(),
    defenceClearance: input.defenceClearance as ApplicantInput["defenceClearance"],
    clearanceHeld: clearanceRequiresLevel
      ? (input.clearanceHeld as ApplicantInput["clearanceHeld"])
      : null,
    itarEligible: input.itarEligible,
    defenceExperience: input.defenceExperience as ApplicantInput["defenceExperience"],
    suitability: input.suitability as ApplicantInput["suitability"],
  };
}

function accessRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function validateSecurityRoleInput(value: unknown): SecurityRoleInput | undefined {
  if (
    !accessRecord(value, [
      "securityRole",
      "specialistAssignments",
      "expected",
      "disciplineLead",
      "mobilityCoordinator",
      "departmentScopes",
    ])
  )
    return;
  const {
    securityRole,
    specialistAssignments,
    expected,
    disciplineLead,
    mobilityCoordinator,
    departmentScopes,
  } = value as Record<string, unknown>;
  const role = baseSecurityRoles.find((candidate) => candidate === securityRole);
  if (!role && securityRole !== null) return;
  if (!accessRecord(expected, ["securityRole", "specialistAssignments"])) return;
  const incumbent = expected as Record<string, unknown>;
  const expectedRole = baseSecurityRoles.find((candidate) => candidate === incumbent.securityRole);
  if (!expectedRole && incumbent.securityRole !== null) return;
  const assignments =
    specialistAssignments === undefined
      ? undefined
      : validateSpecialistAssignments(specialistAssignments);
  const expectedAssignments = validateSpecialistAssignments(incumbent.specialistAssignments);
  if (
    (specialistAssignments !== undefined && !assignments) ||
    !expectedAssignments ||
    (!role && assignments?.length) ||
    (!expectedRole && expectedAssignments.length)
  )
    return;
  const leadUpdate =
    disciplineLead === undefined ? undefined : validateDisciplineLeadUpdate(disciplineLead);
  if (
    disciplineLead !== undefined &&
    (!leadUpdate || (!role && expectedRole && leadUpdate.selected.length))
  )
    return;
  let mobilityUpdate: SecurityRoleInput["mobilityCoordinator"];
  if (mobilityCoordinator !== undefined) {
    if (
      !mobilityCoordinator ||
      typeof mobilityCoordinator !== "object" ||
      Array.isArray(mobilityCoordinator)
    )
      return;
    const command = mobilityCoordinator as Record<string, unknown>;
    if (
      Object.keys(command).some((key) => key !== "expected" && key !== "selected") ||
      !validMobilityDepartments(command.expected) ||
      !validMobilityDepartments(command.selected)
    )
      return;
    mobilityUpdate = { expected: command.expected, selected: command.selected };
  }
  return {
    securityRole: role ?? null,
    specialistAssignments: assignments,
    ...(mobilityUpdate ? { mobilityCoordinator: mobilityUpdate } : {}),
    ...(departmentScopes === undefined
      ? {}
      : { departmentScopes: departmentScopesInput(departmentScopes) }),
    ...(leadUpdate ? { disciplineLead: leadUpdate } : {}),
    expected: { securityRole: expectedRole ?? null, specialistAssignments: expectedAssignments },
  };
}

function validateDisciplineLeadUpdate(value: unknown): DisciplineLeadUpdate | undefined {
  if (!accessRecord(value, ["expected", "selected"])) return;
  const { expected, selected } = value as Record<string, unknown>;
  if (!Array.isArray(expected) || !Array.isArray(selected)) return;
  const positive = (id: unknown): id is number =>
    typeof id === "number" && Number.isSafeInteger(id) && id > 0;
  const snapshot: DisciplineLeadUpdate["expected"] = [];
  const ids = new Set<number>();
  for (const item of expected as unknown[]) {
    if (!accessRecord(item, ["disciplineId", "leadEmployeeId"])) return;
    const { disciplineId, leadEmployeeId } = item as Record<string, unknown>;
    if (
      !positive(disciplineId) ||
      ids.has(disciplineId) ||
      (leadEmployeeId !== null && !positive(leadEmployeeId))
    )
      return;
    ids.add(disciplineId);
    snapshot.push({ disciplineId, leadEmployeeId });
  }
  const selection = (selected as unknown[]).filter(positive);
  if (
    selection.length !== selected.length ||
    new Set(selection).size !== selection.length ||
    selection.some((id) => !ids.has(id))
  )
    return;
  return { expected: snapshot, selected: selection };
}

function validateSpecialistAssignments(value: unknown): SpecialistAssignment[] | undefined {
  if (!Array.isArray(value) || value.length > specialistRoles.length) return;
  const assignments: SpecialistAssignment[] = [];
  for (const item of value as unknown[]) {
    if (!accessRecord(item, ["role", "scope", "departmentIds"])) return;
    const input = item as Record<string, unknown>;
    const role = specialistRoles.find((candidate) => candidate === input.role);
    const scope = input.scope;
    if (
      !role ||
      assignments.some((existing) => existing.role === role) ||
      (scope !== "organisation" && scope !== "departments" && scope !== "legacy") ||
      !Array.isArray(input.departmentIds)
    )
      return;
    const departmentIds = (input.departmentIds as unknown[]).filter(
      (id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0
    );
    if (
      departmentIds.length !== input.departmentIds.length ||
      new Set(departmentIds).size !== departmentIds.length ||
      (scope === "departments" ? departmentIds.length === 0 : departmentIds.length !== 0)
    )
      return;
    assignments.push({ role, scope, departmentIds });
  }
  return canonicalSpecialistAssignments(assignments);
}

function validateThemePreference(value: unknown): ThemePreferenceInput | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  const scheme = input.scheme;
  const mode = input.mode;
  if (scheme !== "corporate" && !vuetiwatchThemeNames.some((name) => name === scheme)) return;
  if (mode !== "system" && mode !== "light" && mode !== "dark") return;
  return { scheme: scheme as ThemeScheme, mode };
}

function validateInterviewInput(value: unknown): InterviewInput | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  const scheduledAt =
    typeof input.scheduledAt === "string" ? new Date(input.scheduledAt) : undefined;
  if (
    !scheduledAt ||
    Number.isNaN(scheduledAt.getTime()) ||
    !Number.isSafeInteger(input.locationId) ||
    (input.locationId as number) < 1 ||
    !Number.isSafeInteger(input.roomId) ||
    (input.roomId as number) < 1 ||
    !Array.isArray(input.panelMemberIds) ||
    // Two-or-more is a soft warning; only an empty panel is invalid here.
    input.panelMemberIds.length < 1 ||
    input.panelMemberIds.length > 9 ||
    !input.panelMemberIds.every((id) => Number.isSafeInteger(id) && id > 0) ||
    new Set(input.panelMemberIds).size !== input.panelMemberIds.length
  )
    return;
  return {
    scheduledAt: scheduledAt.toISOString(),
    locationId: input.locationId as number,
    roomId: input.roomId as number,
    panelMemberIds: input.panelMemberIds,
  };
}

/** A question with neither global nor role-linked applicability is never adopted. */
function questionApplicabilityError(input: InterviewQuestionInput): string | undefined {
  if (!input.appliesToAllRoles && input.roleIds.length === 0) {
    return "A question must apply to all roles or to at least one role.";
  }
  return undefined;
}

function validateQuestionInput(value: unknown): InterviewQuestionInput | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (
    input.orgUnitId !== undefined &&
    (!Number.isSafeInteger(input.orgUnitId) || (input.orgUnitId as number) < 1)
  )
    return;
  const question = typeof input.question === "string" ? input.question.trim() : "";
  if (question.length < 1 || question.length > 1000) return;
  if (input.interviewType !== "technical" && input.interviewType !== "soft-skills") return;
  const expectedAnswer =
    input.expectedAnswer === null
      ? null
      : typeof input.expectedAnswer === "string" && input.expectedAnswer.trim().length > 0
        ? input.expectedAnswer
        : null;
  if (
    !Array.isArray(input.roleIds) ||
    !input.roleIds.every((id) => Number.isSafeInteger(id) && id > 0)
  )
    return;
  if (new Set(input.roleIds as number[]).size !== input.roleIds.length) return;
  // Default only omitted weights; invalid supplied values must fail.
  let weight: number | undefined;
  if (input.weight !== undefined) {
    if (
      typeof input.weight !== "number" ||
      !Number.isInteger(input.weight) ||
      input.weight < 1 ||
      input.weight > 5
    ) {
      return;
    }
    weight = input.weight;
  }
  return {
    ...(input.orgUnitId !== undefined ? { orgUnitId: input.orgUnitId as number } : {}),
    question,
    interviewType: input.interviewType,
    expectedAnswer,
    appliesToAllRoles: input.appliesToAllRoles === true,
    roleIds: input.roleIds as number[],
    weight: weight ?? 1,
  };
}

function validateQuestionAnswer(value: unknown):
  | {
      questionId: number;
      notes: string;
      rating: number | null;
      skipped: boolean;
    }
  | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (!Number.isSafeInteger(input.questionId) || (input.questionId as number) < 1) return;
  if (typeof input.notes !== "string" || input.notes.length > 5000) return;

  // Rating is an optional 0–5 integer. null/undefined means "not rated",
  // which is deliberately distinct from an explicit 0 (the lowest score).
  let rating: number | null;
  if (input.rating === null || input.rating === undefined) {
    rating = null;
  } else if (
    typeof input.rating === "number" &&
    Number.isInteger(input.rating) &&
    input.rating >= 0 &&
    input.rating <= 5
  ) {
    rating = input.rating;
  } else {
    return;
  }

  if (input.skipped !== undefined && typeof input.skipped !== "boolean") return;
  const skipped = input.skipped === true;

  return { questionId: input.questionId as number, notes: input.notes.trim(), rating, skipped };
}
