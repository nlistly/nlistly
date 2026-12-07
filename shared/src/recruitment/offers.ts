import type { SecurityRole } from "../index.js";
export const canSelectForOffer = (role: SecurityRole | null) =>
  role === "manager" || role === "admin";
export const canRecordOfferOutcome = (role: SecurityRole | null) =>
  role === "recruiter" || role === "admin";
export type OfferEventKind = "message" | "negotiating" | "accepted" | "declined";
export type OfferEventInput = {
  body: string;
  requestId: string;
} & (
  | { kind: "accepted"; plannedEmploymentStartDate: string }
  | { kind: Exclude<OfferEventKind, "accepted">; plannedEmploymentStartDate?: never }
);
export interface OfferEvent {
  id: number;
  employeeId: number;
  authorName: string;
  kind: OfferEventKind;
  body: string;
  createdAt: string;
}
export interface OfferDetails {
  applicantId: number;
  rarId: number;
  applicantName: string;
  workflowStateName: string;
  canManage: boolean;
  events: OfferEvent[];
}
export const REJECTED_OFFER_STATE = "Rejected - Offer";
export const OFFER_MESSAGE_MAX_LENGTH = 2000;
