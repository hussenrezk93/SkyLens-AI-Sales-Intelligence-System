import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../app.js';
import { apiRouter } from '../routes.js';
import { env } from '../config/env.js';
import { disconnectDatabase } from '../db/prisma.js';
import { startTestServer, type TestClient } from '../testing/http-client.js';
import { documentedOperations, getOpenApiDocument } from './openapi.js';
import { listRoutes, toOpenApiPath } from './route-introspection.js';

/**
 * The API contract.
 *
 * The point of this file is the drift check. A hand-maintained spec rots the
 * moment someone adds an endpoint and forgets the docs, so the document is
 * compared against the router Express actually has mounted — in both
 * directions. Documentation that can go stale silently is worse than none,
 * because it is trusted.
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;

/** Served publicly and so not part of the described contract. */
const NOT_DOCUMENTED = new Set(['GET /openapi.json', 'GET /docs']);

let client: TestClient;

describe('OpenAPI document', () => {
  before(async () => {
    client = await startTestServer(createApp());
  });

  after(async () => {
    await client.close();
    await disconnectDatabase();
  });

  // --- Drift (the reason this file exists) --------------------------------

  test('every mounted route is documented', async () => {
    const documented = new Set(
      (await documentedOperations()).map(operation => `${operation.method} ${operation.path}`),
    );

    const missing = listRoutes(apiRouter)
      .map(route => `${route.method} ${toOpenApiPath(route.path)}`)
      .filter(key => !NOT_DOCUMENTED.has(key) && !documented.has(key));

    assert.deepEqual(missing, [], `these endpoints exist but are not in the spec:\n  ${missing.join('\n  ')}`);
  });

  test('every documented route actually exists', async () => {
    const mounted = new Set(
      listRoutes(apiRouter).map(route => `${route.method} ${toOpenApiPath(route.path)}`),
    );

    const ghosts = (await documentedOperations())
      .map(operation => `${operation.method} ${operation.path}`)
      .filter(key => !mounted.has(key));

    assert.deepEqual(ghosts, [], `the spec describes endpoints that do not exist:\n  ${ghosts.join('\n  ')}`);
  });

  test('the document covers the whole API surface', async () => {
    const mounted = listRoutes(apiRouter).filter(
      route => !NOT_DOCUMENTED.has(`${route.method} ${toOpenApiPath(route.path)}`),
    );

    assert.ok(mounted.length > 50, `expected the full surface, found ${mounted.length} routes`);
    assert.equal((await documentedOperations()).length, mounted.length);
  });

  // --- Structure ------------------------------------------------------------

  test('it is a valid OpenAPI 3.1 document', async () => {
    const document = await getOpenApiDocument();

    assert.equal(document.openapi, '3.1.0');
    assert.ok((document.info as any).title);
    assert.ok((document.info as any).version);
    assert.ok(Object.keys(document.paths as object).length > 30);
    assert.deepEqual((document.servers as any)[0].url, env.API_PREFIX);
  });

  test('bearer auth is declared and applied to protected operations', async () => {
    const document = await getOpenApiDocument();
    const schemes = (document.components as any).securitySchemes;

    assert.equal(schemes.bearerAuth.type, 'http');
    assert.equal(schemes.bearerAuth.scheme, 'bearer');

    const login = (document.paths as any)['/auth/login'].post;
    const users = (document.paths as any)['/users'].get;

    assert.deepEqual(login.security, [], 'signing in cannot require being signed in');
    assert.deepEqual(users.security, [{ bearerAuth: [] }]);
  });

  test('every operation names a tag that the document declares', async () => {
    const document = await getOpenApiDocument();
    const declared = new Set(((document.tags ?? []) as any[]).map(tag => tag.name));

    for (const [path, methods] of Object.entries(document.paths as object)) {
      for (const [method, operation] of Object.entries(methods as object)) {
        const tags = (operation as any).tags ?? [];
        assert.equal(tags.length, 1, `${method.toUpperCase()} ${path} should have exactly one tag`);
        assert.ok(declared.has(tags[0]), `${method.toUpperCase()} ${path} uses an undeclared tag: ${tags[0]}`);
      }
    }
  });

  test('every operation documents its success and its validation failure', async () => {
    const document = await getOpenApiDocument();

    for (const [path, methods] of Object.entries(document.paths as object)) {
      for (const [method, operation] of Object.entries(methods as object)) {
        const responses = (operation as any).responses;
        const statuses = Object.keys(responses);
        const label = `${method.toUpperCase()} ${path}`;

        assert.ok(
          statuses.some(status => status.startsWith('2')),
          `${label} documents no success response`,
        );
        assert.ok(responses['400'], `${label} documents no validation failure`);
        assert.ok((operation as any).summary, `${label} has no summary`);
      }
    }
  });

  test('a protected operation documents 401, and a permissioned one documents 403', async () => {
    const document = await getOpenApiDocument();
    const users = (document.paths as any)['/users'].get;

    assert.ok(users.responses['401']);
    assert.ok(users.responses['403']);
    assert.match(users.responses['403'].description, /user:manage/);
  });

  test('path parameters are declared as required', async () => {
    const document = await getOpenApiDocument();
    const lead = (document.paths as any)['/leads/{campaignLeadId}'].get;
    const parameter = lead.parameters.find((item: any) => item.in === 'path');

    assert.ok(parameter, 'the path parameter should be declared');
    assert.equal(parameter.name, 'campaignLeadId');
    assert.equal(parameter.required, true);
  });

  test('a query parameter with a default is not marked required', async () => {
    const document = await getOpenApiDocument();
    const leads = (document.paths as any)['/leads'].get;
    const page = leads.parameters.find((item: any) => item.name === 'page');

    // The caller does not have to supply what the server defaults.
    assert.ok(page);
    assert.equal(page.required, false);
    assert.equal(page.schema.default, 1);
  });

  test('request bodies come from the schemas the routes validate against', async () => {
    const document = await getOpenApiDocument();
    const login = (document.paths as any)['/auth/login'].post;
    const schema = login.requestBody.content['application/json'].schema;

    // Derived from loginSchema, so the contract cannot disagree with the check.
    assert.deepEqual(schema.required.sort(), ['email', 'password']);
    assert.equal(schema.properties.email.format, 'email');
  });

  test('the error envelope lists the real error codes', async () => {
    const document = await getOpenApiDocument();
    const codes = ((document.components as any).schemas.Error.properties.error.properties.code.enum) as string[];

    for (const expected of ['VALIDATION_FAILED', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'BUDGET_EXCEEDED']) {
      assert.ok(codes.includes(expected), `missing error code: ${expected}`);
    }
  });

  test('the rules a frontend has to honour are stated in the description', async () => {
    const document = await getOpenApiDocument();
    const description = (document.info as any).description as string;

    // These are the ones a UI gets wrong by default.
    assert.match(description, /404, not 403/i, 'cross-tenant behaviour');
    assert.match(description, /discard the old/i, 'refresh token rotation');
    assert.match(description, /BR-02/, 'no manual score editing');
    assert.match(description, /error\.code/, 'branch on the code, not the message');
  });

  // --- Serving ---------------------------------------------------------------

  test('the spec is served as JSON without authentication', async () => {
    const response = await client.get(api('/openapi.json'));

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(response.body.openapi, '3.1.0');
  });

  test('the public endpoints stay reachable without a token', async () => {
    // Mount order in routes.ts decides this: most feature routers require a
    // token for anything passing through them, so a public endpoint mounted
    // after one of them would start returning 401 with no other symptom.
    for (const path of ['/health', '/ready', '/openapi.json', '/docs']) {
      const response = await client.get(api(path));
      assert.notEqual(response.status, 401, `${path} must not require a token`);
    }
  });

  test('the docs page is served and points at the spec', async () => {
    const response = await client.get(api('/docs'));

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assert.match(response.body as string, new RegExp(`${env.API_PREFIX}/openapi\\.json`));

    // The page loads its renderer from a CDN, so its CSP has to allow that
    // without loosening the policy anywhere else.
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /cdn\.jsdelivr\.net/);
  });
});
