import type { Response } from 'express';
import { z } from 'zod';

/**
 * The single response envelope used by every endpoint.
 *
 * Success : { "data": <payload>, "meta"?: <pagination|extras> }
 * Failure : { "error": { "code", "message", "details"? }, "requestId" }
 *
 * Keeping this shape stable is what lets the frontend be built independently.
 */

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
}

export const sendData = <T>(response: Response, data: T, status = 200): Response =>
  response.status(status).json({ data });

export const sendCreated = <T>(response: Response, data: T): Response => sendData(response, data, 201);

export const sendNoContent = (response: Response): Response => response.status(204).end();

export const sendPage = <T>(response: Response, items: T[], meta: PageMeta, status = 200): Response =>
  response.status(status).json({ data: items, meta });

export const buildPageMeta = (page: number, pageSize: number, total: number): PageMeta => {
  const totalPages = pageSize > 0 ? Math.ceil(total / pageSize) : 0;
  return { page, pageSize, total, totalPages, hasNext: page < totalPages };
};

/** Query-string schema shared by every list endpoint. */
export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});

export type PaginationQuery = z.infer<typeof paginationQuery>;

export const toSkipTake = ({ page, pageSize }: PaginationQuery) => ({
  skip: (page - 1) * pageSize,
  take: pageSize,
});
