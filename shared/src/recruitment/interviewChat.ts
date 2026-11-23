export const INTERVIEW_CHAT_MAX_LENGTH = 2000;
export const INTERVIEW_CHAT_PAGE_SIZE = 100;

export type InterviewChatMessage = {
  id: number;
  interviewId: number;
  employeeId: number;
  senderName: string;
  clientMessageId: string;
  body: string;
  createdAt: string;
};

export type InterviewChatState = {
  messages: InterviewChatMessage[];
  lastReadMessageId: number;
  unreadCount: number;
  canSend: boolean;
  hasMore: boolean;
};

export type InterviewChatInput = { body: string; clientMessageId: string };
