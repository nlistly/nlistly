import { createApp } from "vue";

import "vuetify/styles";
import { createVuetify } from "vuetify";
import { createVuetiwatch, themeList, vuetiwatchThemes } from "vuetiwatch";
import "vuetiwatch/styles.css";
import "./styles/theme-fonts.css";
import "./styles/data-grids.css";
import * as components from "vuetify/components";
import * as directives from "vuetify/directives";
import { aliases, mdi } from "vuetify/iconsets/mdi";
import { resolveInitialThemeName } from "@/composables/platform/useTheme";
import { registerPwa } from "@/lib/platform/pwa";
import "@mdi/font/css/materialdesignicons.css";
import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";

import Root from "./app/Root.vue";
import NotFound from "./pages/common/NotFound.vue";
import Home from "./pages/home/Home.vue";
import Login from "./pages/platform/Login.vue";
import Setup from "./pages/platform/Setup.vue";
import Recruitment from "./pages/recruitment/Recruitment.vue";
import Capability from "./pages/capability/Capability.vue";
import Admin from "./pages/settings/Admin.vue";
import RolePermissions from "./pages/auth/RolePermissions.vue";
import QuestionBank from "./pages/recruitment/QuestionBank.vue";
import ApplicantBoard from "./pages/recruitment/ApplicantBoard.vue";
import Employees from "./pages/people/Employees.vue";
import Applicants from "./pages/recruitment/Applicants.vue";
import Interviews from "./pages/recruitment/Interviews.vue";
import InterviewDetails from "./pages/recruitment/InterviewDetails.vue";
import InterviewJobSummary from "./pages/recruitment/InterviewJobSummary.vue";
import InterviewReview from "./pages/recruitment/InterviewReview.vue";
import HiringDecisions from "./pages/recruitment/HiringDecisions.vue";
import HiringRedirect from "./pages/recruitment/HiringRedirect.vue";
import User from "./pages/platform/User.vue";
import Reports from "./pages/recruitment/Reports.vue";
import Org from "./pages/organisation/Org.vue";
import Teams from "./pages/organisation/Teams.vue";
import DataTransfer from "./pages/transfer/DataTransfer.vue";
import { createRouter, createWebHistory } from "vue-router";
import { type Permission } from "@nlistly/shared";
import { useCurrentUser, accessError } from "@/composables/platform/useCurrentUser";
import { resolveGuardDecision, decisionToRoute } from "@/lib/platform/authGuard";
import { installationRouteDecision } from "@/composables/platform/useInstallation";
import {
  useCapabilityPageAccess,
  type CapabilityPageAccess,
} from "@/composables/capability/useCapabilityPageAccess";

const vuetify = createVuetify({
  components,
  directives,
  defaults: {
    VTable: { gridlines: "all" },
    VDataTable: { gridlines: "all" },
  },
  theme: {
    defaultTheme: resolveInitialThemeName(),
    themes: vuetiwatchThemes,
  },
  icons: {
    defaultSet: "mdi",
    aliases,
    sets: {
      mdi,
    },
  },
});

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", component: Home },
    { path: "/login", component: Login },
    { path: "/setup", component: Setup },
    {
      path: "/user",
      component: User,
      meta: { requiresAuth: true },
    },
    {
      path: "/recruitment",
      component: Recruitment,
      meta: { requiresAuth: true, requiresPermission: "manage:rar" },
    },
    {
      path: "/rar/:rarId",
      component: ApplicantBoard,
      meta: { requiresAuth: true, requiresPermission: "manage:rar" },
    },
    {
      path: "/applicants",
      component: Applicants,
      meta: { requiresAuth: true, requiresPermission: "manage:applicants" },
    },
    {
      path: "/offers/:applicantId",
      component: HiringRedirect,
      meta: { requiresAuth: true, requiresPermission: "manage:applicants" },
    },
    {
      path: "/interviews",
      component: Interviews,
      meta: { requiresAuth: true },
    },
    {
      path: "/interviews/:id",
      component: InterviewDetails,
      meta: { requiresAuth: true },
    },
    {
      path: "/interviews/:id/job-summary",
      component: InterviewJobSummary,
      meta: { requiresAuth: true },
    },
    {
      path: "/interview-review/:type/:applicantId",
      component: InterviewReview,
      meta: { requiresAuth: true, requiresPermission: "manage:review-decisions" },
    },
    {
      path: "/final-assessments/:rarId",
      redirect: (to) => ({
        path: `/hiring-decisions/${to.params.rarId}`,
        query: to.query,
        hash: to.hash,
      }),
      meta: { requiresAuth: true, requiresPermission: "manage:applicants" },
    },
    {
      path: "/hiring-decisions/:rarId",
      component: HiringDecisions,
      meta: { requiresAuth: true, requiresPermission: "manage:applicants" },
    },
    {
      path: "/employees",
      component: Employees,
      meta: { requiresAuth: true, requiresPermission: "manage:people" },
    },
    {
      path: "/teams",
      component: Teams,
      meta: { requiresAuth: true, requiresPermission: "view:teams" },
    },
    {
      path: "/org",
      component: Org,
      meta: { requiresAuth: true, requiresPermission: "view:org" },
    },

    {
      path: "/reports",
      component: Reports,
      meta: { requiresAuth: true, requiresPermission: "view:reports" },
    },
    {
      path: "/capability",
      component: Capability,
      meta: { requiresAuth: true, requiresPermission: "view:capability" },
      children: [
        { path: "", redirect: "/capability/me" },
        { path: "me", component: () => import("@/pages/capability/MyDevelopment.vue") },
        { path: "development", component: () => import("@/pages/capability/MyDevelopment.vue") },
        { path: "skills", component: () => import("@/pages/capability/Skills.vue") },
        { path: "reviews", component: () => import("@/pages/capability/Reviews.vue") },
        { path: "reviews/:id", component: () => import("@/pages/capability/ReviewDetail.vue") },
        {
          path: "team",
          component: () => import("@/pages/capability/Reviews.vue"),
          meta: { requiresCapability: "team" },
        },
        {
          path: "team/skills",
          component: () => import("@/pages/capability/Skills.vue"),
          meta: { requiresCapability: "team" },
        },
        {
          path: "discipline",
          component: () => import("@/pages/capability/Reviews.vue"),
          meta: { requiresCapability: "discipline" },
        },
        {
          path: "discipline/expectations",
          component: () => import("@/pages/capability/Frameworks.vue"),
          meta: { requiresCapability: "discipline" },
        },
        {
          path: "discipline/qualifications",
          component: () => import("@/components/capability/CapabilityGovernance.vue"),
          meta: { requiresCapability: "discipline" },
        },
        {
          path: "discipline/exceptions",
          component: () => import("@/components/capability/CapabilityGovernance.vue"),
          meta: { requiresCapability: "discipline" },
        },
        { path: "teams/:teamId", component: () => import("@/pages/capability/Teams.vue") },
        { path: "mobility", component: () => import("@/pages/capability/Mobility.vue") },
        { path: "mobility/inbox", component: () => import("@/pages/capability/MobilityInbox.vue") },

        {
          path: "frameworks",
          component: () => import("@/pages/capability/Frameworks.vue"),
          props: { readOnly: true },
        },
      ],
    },
    {
      path: "/data-transfer",
      component: DataTransfer,
      meta: { requiresAuth: true, requiresPermission: "view:capability" },
    },
    {
      path: "/data-transfer/workday-import",
      component: () => import("@/pages/transfer/WorkdayImport.vue"),
      meta: { requiresAuth: true, requiresPermission: "import:workday" },
    },
    {
      path: "/data-transfer/employee-import",
      component: () => import("@/pages/transfer/EmployeeImport.vue"),
      meta: { requiresAuth: true, requiresPermission: "import:employees" },
    },
    {
      path: "/data-transfer/historical-import",
      component: () => import("@/pages/transfer/HistoricalAssessmentImport.vue"),
      meta: { requiresAuth: true, requiresPermission: "import:historical-assessments" },
    },
    {
      path: "/data-transfer/export",
      component: () => import("@/pages/transfer/DataExport.vue"),
      meta: { requiresAuth: true, requiresPermission: "export:data" },
    },
    {
      path: "/data-transfer/historical-assessments",
      component: () => import("@/pages/transfer/HistoricalAssessments.vue"),
      meta: { requiresAuth: true, requiresPermission: "view:capability" },
    },
    {
      path: "/data-transfer/historical-assessments/:id",
      component: () => import("@/pages/transfer/HistoricalAssessmentDetail.vue"),
      meta: { requiresAuth: true, requiresPermission: "view:capability" },
    },
    {
      path: "/admin",
      component: Admin,
      meta: { requiresAuth: true, requiresPermission: "view:settings" },
    },
    {
      path: "/admin/questions",
      component: QuestionBank,
      meta: { requiresAuth: true, requiresPermission: "manage:question-bank" },
    },
    {
      path: "/admin/capability",
      component: () => import("@/pages/capability/CapabilitySettings.vue"),
      meta: { requiresAuth: true, requiresPermission: "manage:settings" },
      children: [
        { path: "", component: () => import("@/components/capability/CapabilityAppointments.vue") },
        { path: "benchmarks", component: () => import("@/pages/capability/Benchmarks.vue") },
        { path: "skills", component: () => import("@/pages/capability/SkillSettings.vue") },
      ],
    },
    {
      path: "/admin/roles",
      component: RolePermissions,
      meta: { requiresAuth: true, requiresPermission: "view:settings" },
    },
    {
      path: "/admin/menu",
      component: () => import("@/pages/platform/MenuConfiguration.vue"),
      meta: { requiresAuth: true, requiresPermission: "manage:settings" },
    },
    {
      path: "/admin/feedback",
      component: () => import("@/pages/platform/Feedback.vue"),
      meta: { requiresAuth: true, requiresPermission: "manage:settings" },
    },
    { path: "/:pathMatch(.*)*", component: NotFound },
  ],
});

const { refreshMe } = useCurrentUser();

router.beforeEach(async (to) => {
  const installationDecision = await installationRouteDecision(to.path);
  if (installationDecision !== true) return installationDecision;
  if (to.meta.requiresAuth !== true) return true;
  try {
    const me = await refreshMe();
    const permission = to.meta.requiresPermission as Permission | undefined;
    const requiresCapability = to.meta.requiresCapability as keyof CapabilityPageAccess | undefined;
    const capabilityAccess =
      me && (requiresCapability || permission === "import:historical-assessments")
        ? await useCapabilityPageAccess().refresh(me)
        : undefined;
    return decisionToRoute(
      resolveGuardDecision(
        me
          ? {
              role: me.role,
              firstName: me.firstName,
              capabilityAccess,
              historicalImportAllowed: capabilityAccess?.discipline,
            }
          : null,
        accessError.value,
        {
          requiresAuth: to.meta.requiresAuth as boolean | undefined,
          requiresPermission: to.meta.requiresPermission as Permission | undefined,
          requiresCapability,
        }
      )
    );
  } catch {
    return { path: "/" };
  }
});

void registerPwa();

createApp(Root)
  .use(router)
  .use(vuetify)
  .use(createVuetiwatch(vuetify, { themes: themeList, attribute: false }))
  .mount("#app");
