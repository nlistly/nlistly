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
import GraduateProgrammeSettings from "./pages/graduates/GraduateProgrammeSettings.vue";
import GraduateWorkspace from "./pages/graduates/GraduateWorkspace.vue";
import InductionWorkspace from "./pages/induction/InductionWorkspace.vue";
import InductionDetail from "./pages/induction/InductionDetail.vue";
import InductionSettings from "./pages/induction/InductionSettings.vue";
import MyDevelopment from "./pages/capability/MyDevelopment.vue";
import CapabilitySkills from "./pages/capability/Skills.vue";
import CapabilityReviews from "./pages/capability/Reviews.vue";
import CapabilityReviewDetail from "./pages/capability/ReviewDetail.vue";
import CapabilityFrameworks from "./pages/capability/Frameworks.vue";
import CapabilityGovernance from "./components/capability/CapabilityGovernance.vue";
import CapabilityTeams from "./pages/capability/Teams.vue";
import Mobility from "./pages/capability/Mobility.vue";
import MobilityInbox from "./pages/capability/MobilityInbox.vue";
import WorkdayImport from "./pages/transfer/WorkdayImport.vue";
import EmployeeImport from "./pages/transfer/EmployeeImport.vue";
import HistoricalAssessmentImport from "./pages/transfer/HistoricalAssessmentImport.vue";
import DataExport from "./pages/transfer/DataExport.vue";
import HistoricalAssessments from "./pages/transfer/HistoricalAssessments.vue";
import HistoricalAssessmentDetail from "./pages/transfer/HistoricalAssessmentDetail.vue";
import CapabilitySettings from "./pages/capability/CapabilitySettings.vue";
import CapabilityAppointments from "./components/capability/CapabilityAppointments.vue";
import CapabilityBenchmarks from "./pages/capability/Benchmarks.vue";
import CapabilitySkillSettings from "./pages/capability/SkillSettings.vue";
import MenuConfiguration from "./pages/platform/MenuConfiguration.vue";
import Feedback from "./pages/platform/Feedback.vue";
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
      path: "/graduates",
      component: GraduateWorkspace,
      meta: { requiresAuth: true, requiresPermission: "manage:graduates" },
    },
    {
      path: "/induction",
      component: InductionWorkspace,
      meta: { requiresAuth: true, requiresPermission: "manage:induction" },
    },
    {
      path: "/induction/:id",
      component: InductionDetail,
      meta: { requiresAuth: true, requiresPermission: "manage:induction" },
    },
    {
      path: "/admin/graduates",
      component: GraduateProgrammeSettings,
      meta: { requiresAuth: true, requiresPermission: "manage:settings" },
    },
    {
      path: "/admin/induction",
      component: InductionSettings,
      meta: { requiresAuth: true, requiresPermission: "manage:settings" },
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
        { path: "me", component: MyDevelopment },
        { path: "development", component: MyDevelopment },
        { path: "skills", component: CapabilitySkills },
        { path: "reviews", component: CapabilityReviews },
        { path: "reviews/:id", component: CapabilityReviewDetail },
        {
          path: "team",
          component: CapabilityReviews,
          meta: { requiresCapability: "team" },
        },
        {
          path: "team/skills",
          component: CapabilitySkills,
          meta: { requiresCapability: "team" },
        },
        {
          path: "discipline",
          component: CapabilityReviews,
          meta: { requiresCapability: "discipline" },
        },
        {
          path: "discipline/expectations",
          component: CapabilityFrameworks,
          meta: { requiresCapability: "discipline" },
        },
        {
          path: "discipline/qualifications",
          component: CapabilityGovernance,
          meta: { requiresCapability: "discipline" },
        },
        {
          path: "discipline/exceptions",
          component: CapabilityGovernance,
          meta: { requiresCapability: "discipline" },
        },
        { path: "teams/:teamId", component: CapabilityTeams },
        { path: "mobility", component: Mobility },
        { path: "mobility/inbox", component: MobilityInbox },

        {
          path: "frameworks",
          component: CapabilityFrameworks,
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
      component: WorkdayImport,
      meta: { requiresAuth: true, requiresPermission: "import:workday" },
    },
    {
      path: "/data-transfer/employee-import",
      component: EmployeeImport,
      meta: { requiresAuth: true, requiresPermission: "import:employees" },
    },
    {
      path: "/data-transfer/historical-import",
      component: HistoricalAssessmentImport,
      meta: { requiresAuth: true, requiresPermission: "import:historical-assessments" },
    },
    {
      path: "/data-transfer/export",
      component: DataExport,
      meta: { requiresAuth: true, requiresPermission: "export:data" },
    },
    {
      path: "/data-transfer/historical-assessments",
      component: HistoricalAssessments,
      meta: { requiresAuth: true, requiresPermission: "view:capability" },
    },
    {
      path: "/data-transfer/historical-assessments/:id",
      component: HistoricalAssessmentDetail,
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
      component: CapabilitySettings,
      meta: { requiresAuth: true, requiresPermission: "manage:settings" },
      children: [
        { path: "", component: CapabilityAppointments },
        { path: "benchmarks", component: CapabilityBenchmarks },
        { path: "skills", component: CapabilitySkillSettings },
      ],
    },
    {
      path: "/admin/roles",
      component: RolePermissions,
      meta: { requiresAuth: true, requiresPermission: "view:settings" },
    },
    {
      path: "/admin/menu",
      component: MenuConfiguration,
      meta: { requiresAuth: true, requiresPermission: "manage:settings" },
    },
    {
      path: "/admin/feedback",
      component: Feedback,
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
