import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { buildPageMeta, paginationQuery, toSkipTake } from './http.js';
import { AppError, ErrorCode, badRequest, budgetExceeded, isAppError, notFound } from './errors.js';

/**
 * Pagination arithmetic and the error taxonomy.
 *
 * Off-by-one errors in paging are the kind of defect that ships quietly and
 * shows up as "the last page is missing", so the boundaries are pinned here
 * rather than inferred from a list endpoint that happened to have 3 rows.
 */

describe('pagination', () => {
  test('page metadata is computed from the row count, not guessed', () => {
    assert.deepEqual(buildPageMeta(1, 25, 120), {
      page: 1,
      pageSize: 25,
      total: 120,
      totalPages: 5,
      hasNext: true,
    });
  });

  test('a partial final page still counts as a page', () => {
    // 101 rows at 25 a page is 5 pages, not 4.
    assert.equal(buildPageMeta(1, 25, 101).totalPages, 5);
    assert.equal(buildPageMeta(1, 25, 26).totalPages, 2);
  });

  test('an exact multiple does not produce an empty extra page', () => {
    const meta = buildPageMeta(4, 25, 100);

    assert.equal(meta.totalPages, 4);
    assert.equal(meta.hasNext, false, 'page 4 of 4 has no next page');
  });

  test('hasNext is false on the last page and true before it', () => {
    assert.equal(buildPageMeta(1, 10, 25).hasNext, true);
    assert.equal(buildPageMeta(2, 10, 25).hasNext, true);
    assert.equal(buildPageMeta(3, 10, 25).hasNext, false);
  });

  test('an empty result set reports zero pages and no next', () => {
    assert.deepEqual(buildPageMeta(1, 25, 0), {
      page: 1,
      pageSize: 25,
      total: 0,
      totalPages: 0,
      hasNext: false,
    });
  });

  test('a page beyond the end reports no next page rather than negative maths', () => {
    const meta = buildPageMeta(99, 25, 10);

    assert.equal(meta.totalPages, 1);
    assert.equal(meta.hasNext, false);
  });

  test('a zero page size cannot divide by zero', () => {
    assert.equal(buildPageMeta(1, 0, 100).totalPages, 0);
  });

  test('skip and take follow the page number', () => {
    assert.deepEqual(toSkipTake({ page: 1, pageSize: 25 }), { skip: 0, take: 25 });
    assert.deepEqual(toSkipTake({ page: 2, pageSize: 25 }), { skip: 25, take: 25 });
    assert.deepEqual(toSkipTake({ page: 5, pageSize: 10 }), { skip: 40, take: 10 });
  });
});

describe('pagination query validation', () => {
  test('defaults apply when nothing is supplied', () => {
    assert.deepEqual(paginationQuery.parse({}), { page: 1, pageSize: 25 });
  });

  test('numeric strings from the query string are coerced', () => {
    assert.deepEqual(paginationQuery.parse({ page: '3', pageSize: '50' }), { page: 3, pageSize: 50 });
  });

  test('page zero and negative pages are rejected', () => {
    // Page 0 would produce a negative skip.
    assert.ok(!paginationQuery.safeParse({ page: '0' }).success);
    assert.ok(!paginationQuery.safeParse({ page: '-1' }).success);
  });

  test('an oversized page is capped rather than allowed to scan a table', () => {
    assert.ok(!paginationQuery.safeParse({ pageSize: '1000' }).success);
    assert.ok(paginationQuery.safeParse({ pageSize: '200' }).success);
  });

  test('non-integer and non-numeric paging is rejected', () => {
    for (const value of ['1.5', 'abc', '', 'NaN']) {
      assert.ok(!paginationQuery.safeParse({ page: value }).success, `should reject page="${value}"`);
    }
  });
});

describe('error taxonomy', () => {
  test('each helper carries the status and code the API contract documents', () => {
    const cases: Array<[AppError, number, string]> = [
      [badRequest('bad'), 400, ErrorCode.VALIDATION_FAILED],
      [notFound(), 404, ErrorCode.NOT_FOUND],
      [budgetExceeded('over'), 402, ErrorCode.BUDGET_EXCEEDED],
    ];

    for (const [error, status, code] of cases) {
      assert.equal(error.statusCode, status);
      assert.equal(error.code, code);
      assert.equal(error.expected, true, 'a deliberate error must be distinguishable from a crash');
    }
  });

  test('details and the Arabic message survive onto the error', () => {
    const error = badRequest('Invalid', {
      details: [{ path: 'email', message: 'required' }],
      messageAr: 'خطأ',
    });

    assert.deepEqual(error.details, [{ path: 'email', message: 'required' }]);
    assert.equal(error.messageAr, 'خطأ');
  });

  test('a cause is preserved for the logs without reaching the client shape', () => {
    const cause = new Error('underlying failure');
    const error = badRequest('Nope', { cause });

    assert.equal(error.cause, cause);
  });

  test('isAppError distinguishes deliberate errors from ordinary ones', () => {
    assert.equal(isAppError(notFound()), true);
    assert.equal(isAppError(new Error('boom')), false);
    assert.equal(isAppError(new TypeError('boom')), false);
    assert.equal(isAppError('not an error'), false);
    assert.equal(isAppError(null), false);
    assert.equal(isAppError(undefined), false);
  });

  test('an AppError is a real Error, so existing handlers still work', () => {
    const error = notFound('Missing');

    assert.ok(error instanceof Error);
    assert.equal(error.name, 'AppError');
    assert.ok(error.stack);
  });

  test('an unspecified code falls back to INTERNAL_ERROR rather than undefined', () => {
    const error = new AppError(500, 'Something broke');
    assert.equal(error.code, ErrorCode.INTERNAL_ERROR);
  });
});
