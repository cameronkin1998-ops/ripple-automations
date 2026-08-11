import { z } from "zod";

/**
 * Wait durations must be a single unambiguous integer + unit (e.g. "2h", "3d",
 * "15m"). No decimals, no compound durations like "1d12h" — those are
 * ambiguous about rounding/ordering and are rejected rather than guessed at.
 */
export const WAIT_DURATION_PATTERN = /^([1-9][0-9]*)(m|h|d)$/;

export const waitDurationSchema = z
  .string()
  .regex(
    WAIT_DURATION_PATTERN,
    'Wait duration must be a positive integer followed by a single unit: "m" (minutes), "h" (hours), or "d" (days) — e.g. "15m", "2h", "3d". Compound or decimal durations are not supported.',
  );

export const triggerSchema = z
  .discriminatedUnion("type", [
    z
      .object({
        type: z.literal("form_submitted"),
        formId: z.string().min(1).optional(),
        formName: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("tag_added"),
        tag: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("opportunity_stage_changed"),
        pipeline: z.string().min(1),
        stage: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("appointment_booked"),
        calendarId: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("contact_created"),
      })
      .strict(),
    z
      .object({
        type: z.literal("inbound_webhook"),
      })
      .strict(),
    z
      .object({
        type: z.literal("birthday"),
      })
      .strict(),
  ])
  .superRefine((trigger, ctx) => {
    if (trigger.type === "form_submitted" && !trigger.formId && !trigger.formName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Trigger 'form_submitted' requires either 'formId' or 'formName'. Add one and retry.",
        path: ["formId"],
      });
    }
  });

export type Trigger = z.infer<typeof triggerSchema>;

const conditionSchema = z
  .object({
    field: z.string().min(1),
    operator: z.enum([
      "equals",
      "not_equals",
      "contains",
      "not_contains",
      "greater_than",
      "less_than",
      "is_empty",
      "is_not_empty",
    ]),
    value: z.string().optional(),
  })
  .strict();

export type Condition = z.infer<typeof conditionSchema>;

const baseStepSchemas = {
  send_email: z
    .object({
      type: z.literal("send_email"),
      subject: z.string().min(1),
      body: z.string().min(1),
      fromName: z.string().min(1).optional(),
    })
    .strict(),
  send_sms: z
    .object({
      type: z.literal("send_sms"),
      body: z.string().min(1),
    })
    .strict(),
  wait: z
    .object({
      type: z.literal("wait"),
      duration: waitDurationSchema,
    })
    .strict(),
  add_tag: z
    .object({
      type: z.literal("add_tag"),
      tag: z.string().min(1),
    })
    .strict(),
  remove_tag: z
    .object({
      type: z.literal("remove_tag"),
      tag: z.string().min(1),
    })
    .strict(),
  update_field: z
    .object({
      type: z.literal("update_field"),
      field: z.string().min(1),
      value: z.string(),
    })
    .strict(),
  create_opportunity: z
    .object({
      type: z.literal("create_opportunity"),
      pipeline: z.string().min(1),
      stage: z.string().min(1),
      value: z.number().nonnegative().optional(),
    })
    .strict(),
  webhook: z
    .object({
      type: z.literal("webhook"),
      url: z.string().url(),
      method: z.enum(["GET", "POST"]),
      body: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
};

// `if_else` and `goal` nest `Step[]`, so the full Step union is defined via
// z.lazy to allow the recursive reference.
export type Step =
  | z.infer<typeof baseStepSchemas.send_email>
  | z.infer<typeof baseStepSchemas.send_sms>
  | z.infer<typeof baseStepSchemas.wait>
  | z.infer<typeof baseStepSchemas.add_tag>
  | z.infer<typeof baseStepSchemas.remove_tag>
  | z.infer<typeof baseStepSchemas.update_field>
  | z.infer<typeof baseStepSchemas.create_opportunity>
  | z.infer<typeof baseStepSchemas.webhook>
  | { type: "if_else"; condition: Condition; then: Step[]; else: Step[] }
  | { type: "goal"; condition: Condition; then: Step[] };

export const stepSchema: z.ZodType<Step> = z.lazy(() =>
  z.discriminatedUnion("type", [
    baseStepSchemas.send_email,
    baseStepSchemas.send_sms,
    baseStepSchemas.wait,
    baseStepSchemas.add_tag,
    baseStepSchemas.remove_tag,
    baseStepSchemas.update_field,
    baseStepSchemas.create_opportunity,
    baseStepSchemas.webhook,
    z
      .object({
        type: z.literal("if_else"),
        condition: conditionSchema,
        then: z.array(stepSchema),
        else: z.array(stepSchema),
      })
      .strict(),
    z
      .object({
        type: z.literal("goal"),
        condition: conditionSchema,
        then: z.array(stepSchema),
      })
      .strict(),
  ]),
);

export const workflowDSLSchema = z
  .object({
    name: z.string().min(1, "Workflow 'name' must not be empty."),
    status: z.enum(["draft", "published"]),
    trigger: triggerSchema,
    steps: z.array(stepSchema).min(1, "Workflow must have at least one step."),
  })
  .strict();

export type WorkflowDSL = z.infer<typeof workflowDSLSchema>;
