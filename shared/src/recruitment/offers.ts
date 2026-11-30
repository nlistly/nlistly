import type { SecurityRole } from "../index.js";
export const canSelectForOffer = (role: SecurityRole | null) =>
  role === "manager" || role === "admin";
export const canRecordOfferOutcome = (role: SecurityRole | null) =>
  role === "recruiter" || role === "admin";
export type OfferEventKind = "message" | "negotiating" | "accepted" | "declined";
export interface OfferEventInput {
  kind: OfferEventKind;
  body: string;
  requestId: string;
}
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
