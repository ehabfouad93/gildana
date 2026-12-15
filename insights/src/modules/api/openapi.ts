import { z } from "zod";
import { batchSchema, eventSchema, identifySchema, listQuery } from "./schemas";
import { activateBody, audienceBody, audiencePatch } from "./audiences";
import { experimentBody, revenueQuery } from "./revenue";

/** The OpenAPI 3.1 document for /api/v1, generated from the same zod schemas that validate requests. */

const json = (s: z.ZodType) => z.toJSONSchema(s, { target: "openapi-3.0", io: "input", unrepresentable: "any" }) as Record<string, unknown>;

/** The rule tree is recursive; it is documented as an object (the builder in the app shows every condition). */
function rule(schema: Record<string, unknown>) {
  const props = { ...((schema.properties as Record<string, unknown>) ?? {}) };
  props.rule = { type: "object", description: "{ op: 'and' | 'or', not?: boolean, items: [condition | group] }. Conditions: { kind: 'event', type, days?, count?, op?, not?, projectId? }, { kind: 'visits', op, count, days }, { kind: 'stage', in: [...] }, { kind: 'project', projectId }, { kind: 'score', score: 'intent'|'value'|'identity'|'probability', op, value }, { kind: 'consent', purpose, status }, { kind: 'contact', has }, { kind: 'source', value }, { kind: 'seen', field, within, days }, { kind: 'city', in }, { kind: 'budget', op, value }, { kind: 'audience', audienceId, not? }.", example: { op: "and", items: [{ kind: "event", type: "payment_plan_view", days: 30 }, { kind: "visits", op: ">=", count: 2, days: 7 }, { kind: "score", score: "intent", op: ">=", value: 60 }, { kind: "event", type: "reservation", not: true }] } };
  const { $defs: _d, definitions: _x, ...rest } = schema;
  return { ...rest, properties: props };
}

const err = { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
const okJson = (description: string, ref?: string) => ({ description, content: { "application/json": { schema: ref ? { $ref: `#/components/schemas/${ref}` } : { type: "object" } } } });
const idParam = { name: "id", in: "path", required: true, schema: { type: "string" } };

export function openApi(baseUrl: string) {
  const query = json(listQuery) as { properties: Record<string, Record<string, unknown>> };
  return {
    openapi: "3.1.0",
    info: {
      title: "Gildana Insights API", version: "1.0.0",
      description: "Customer data platform API: unified customer profiles, identity resolution, timelines, scores and server-side events.\n\nAuthenticate with a workspace API key (Settings → API keys): `Authorization: Bearer gk_…`. Keys have scopes `read`, `write` and `pii` (contact details in responses). 600 calls a minute per key.\n\nIdentity is deterministic: records join on CRM ID, account ID, WhatsApp ID, phone or email only — never on IP address or behaviour. Weak matches go to a review queue instead of merging.",
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "Workspace API key (gk_…)" } },
      schemas: {
        Error: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } } },
        Identify: json(identifySchema), Event: json(eventSchema), Batch: json(batchSchema),
        Experiment: json(experimentBody),
        AudienceIn: rule(json(audienceBody)), AudiencePatch: rule(json(audiencePatch)), Activate: json(activateBody),
        Customer: {
          type: "object",
          properties: {
            id: { type: "string" }, name: { type: "string" }, stage: { type: "string" }, phone: { type: "string", nullable: true, description: "Masked unless the key has the pii scope" },
            email: { type: "string", nullable: true }, scores: { type: "object", properties: { identity: { type: "integer" }, intent: { type: "integer" }, value: { type: "integer" } } },
            projectIds: { type: "array", items: { type: "string" } }, sources: { type: "array", items: { type: "string" } }, firstSeenAt: { type: "string", format: "date-time" }, lastSeenAt: { type: "string", format: "date-time" },
          },
        },
      },
    },
    paths: {
      "/customers": {
        get: {
          summary: "List customers", tags: ["Customers"],
          parameters: Object.entries(query.properties).map(([name, schema]) => ({ name, in: "query", required: false, schema, description: (schema as { description?: string }).description })),
          responses: { 200: okJson("A page of customers: { items, nextCursor }"), 401: err, 403: err },
        },
      },
      "/customers/{id}": { get: { summary: "One customer: profile, identifiers with match method, confidence and evidence, merges, consent, score explanations", tags: ["Customers"], parameters: [idParam], responses: { 200: okJson("Customer"), 404: err } } },
      "/customers/{id}/timeline": { get: { summary: "Chronological timeline: ad leads, website visits and key actions, CRM and WhatsApp events", tags: ["Customers"], parameters: [idParam, { name: "limit", in: "query", schema: { type: "integer", maximum: 500 } }], responses: { 200: okJson("{ items }"), 404: err } } },
      "/customers/{id}/scores": { get: { summary: "Identity confidence, purchase intent and value, each with the reasons behind it", tags: ["Customers"], parameters: [idParam], responses: { 200: okJson("Scores"), 404: err } } },
      "/customers/identify": {
        post: {
          summary: "Find or create the customer for these identifiers", description: "Attaches new identifiers, merges profiles only on strong deterministic proof, and queues doubtful matches for review. Needs the write scope.",
          tags: ["Customers"], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Identify" } } } },
          responses: { 200: okJson("{ customer_id, created, merged, reviews }"), 400: err, 403: err },
        },
      },
      "/events/track": { post: { summary: "Record one server-side event (CRM stage, meeting, reservation, purchase, WhatsApp…)", tags: ["Events"], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Event" } } } }, responses: { 200: okJson("{ customer_id, duplicate }"), 400: err } } },
      "/customers/{id}/prediction": { get: { summary: "Likely next step, probability, typical days and next best action — with the history it is based on", tags: ["Customers"], parameters: [idParam], responses: { 200: okJson("Prediction"), 404: err } } },
      "/audiences": {
        get: { summary: "List audiences with their ad-platform destinations", tags: ["Audiences"], responses: { 200: okJson("{ items }") } },
        post: { summary: "Create a rule-based audience (evaluated at once, then every 15 minutes)", tags: ["Audiences"], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/AudienceIn" } } } }, responses: { 201: okJson("Audience"), 400: err } },
      },
      "/audiences/{id}": {
        get: { summary: "One audience", tags: ["Audiences"], parameters: [idParam], responses: { 200: okJson("Audience"), 404: err } },
        patch: { summary: "Change name, rule or status", tags: ["Audiences"], parameters: [idParam], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/AudiencePatch" } } } }, responses: { 200: okJson("Audience"), 404: err, 409: err } },
      },
      "/audiences/{id}/evaluate": { post: { summary: "Re-evaluate membership now", tags: ["Audiences"], parameters: [idParam], responses: { 200: okJson("{ entered, left, size }") } } },
      "/audiences/{id}/activate": { post: { summary: "Sync to an ad account: Meta custom audience, Google Customer Match or TikTok custom audience (hashed phones and emails)", tags: ["Audiences"], parameters: [idParam], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Activate" } } } }, responses: { 200: okJson("Audience with destinations — `matched` only when the platform reported it"), 422: err } } },
      "/audiences/{id}/sync": { post: { summary: "Push the latest additions and removals now", tags: ["Audiences"], parameters: [idParam], responses: { 200: okJson("Audience") } } },
      "/audiences/{id}/insights": { get: { summary: "Size, entered / left in 7 days, outcomes after entering (attributed, not incremental)", tags: ["Audiences"], parameters: [idParam], responses: { 200: okJson("Insights") } } },
      "/integrations/crm/{id}/webhook": {
        post: {
          summary: "Inbound CRM webhook (Revenect or any CRM): leads, stage changes, meetings, reservations, sales, WhatsApp messages", tags: ["Integrations"], security: [],
          description: "Authenticate with `X-Gildana-Signature: sha256=<HMAC-SHA256 of the raw body with the connection secret>`, `Authorization: Bearer <secret>`, or `?token=<secret>`. Body: one record, a list, or `{ data: [...] }`, up to 500 records. Field names and stage names are mapped per connection (Customers → CRM & conversions).",
          parameters: [idParam], requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } }, responses: { 200: okJson("{ accepted, duplicates, failed }"), 401: err },
        },
      },
      "/analytics/revenue": {
        get: {
          summary: "Spend joined to attributed outcomes (qualified, meetings, reservations, sales, revenue) with CPL, CPQL, cost per meeting / reservation, CAC and ROAS", tags: ["Revenue"],
          description: "Attributed: credit for outcomes under the chosen model (last, first, linear, position-based 40/20/40; 90-day window, direct visits aren't touches). Not experimentally measured incrementality — see /experiments.",
          parameters: Object.entries((json(revenueQuery) as { properties: Record<string, Record<string, unknown>> }).properties).map(([name, schema]) => ({ name, in: "query", required: false, schema })),
          responses: { 200: okJson("{ rows, total }") },
        },
      },
      "/analytics/funnel": { get: { summary: "Leads → qualified → meetings → attended → reservations → sales with step conversion and cost per step", tags: ["Revenue"], parameters: Object.entries((json(revenueQuery) as { properties: Record<string, Record<string, unknown>> }).properties).filter(([n]) => n !== "by").map(([name, schema]) => ({ name, in: "query", required: false, schema })), responses: { 200: okJson("Funnel") } } },
      "/experiments": {
        get: { summary: "Holdout experiments with their measured incremental results (difference, 95% interval, p-value)", tags: ["Revenue"], responses: { 200: okJson("{ items }") } },
        post: { summary: "Start a holdout experiment on a synced audience", tags: ["Revenue"], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Experiment" } } } }, responses: { 201: okJson("Experiment"), 409: err } },
      },
      "/experiments/{id}": { get: { summary: "One experiment and its result", tags: ["Revenue"], parameters: [idParam], responses: { 200: okJson("Experiment"), 404: err } } },
      "/ml/models": { get: { summary: "Outcome models: version, in use or not (and why), validation on recent history they never saw", tags: ["Models"], responses: { 200: okJson("{ items }") } } },
      "/copilot/ask": {
        post: {
          summary: "Ask the marketing copilot — answered only from this workspace's data, with in-app evidence links and suggested to-dos", tags: ["Copilot"],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["question"], properties: { question: { type: "string" }, days: { type: "string", enum: ["7", "14", "30", "90"] }, company_id: { type: "string" }, history: { type: "array", items: { type: "object", properties: { role: { type: "string" }, text: { type: "string" } } } } } } } } },
          responses: { 200: okJson("{ text, by, suggestions }"), 422: err },
        },
      },
      "/sites/{id}/access-log": { post: { summary: "Send a web server access log (plain text or gzip) for the AI-bot report", description: "nginx/Apache combined format. Counts for the days in the log replace earlier counts for those days. Needs the write permission.", tags: ["Websites"], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], requestBody: { required: true, content: { "text/plain": { schema: { type: "string" } }, "application/gzip": { schema: { type: "string", format: "binary" } } } }, responses: { 200: okJson("{ lines, matched, days }"), 400: err, 404: err } } },
      "/events/batch": { post: { summary: "Record up to 500 events", tags: ["Events"], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Batch" } } } }, responses: { 200: okJson("{ accepted, duplicates, failed: [{ index, error }] }"), 400: err } } },
    },
  };
}
