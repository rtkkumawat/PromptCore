import { z } from 'zod';

export const SummarySchema = z.object({
  summary: z.string().trim().min(1).max(5000),
  keyPoints: z.array(z.string().trim().min(1).max(1000)).min(1).max(20),
  tone: z.enum(['formal', 'casual', 'technical', 'neutral']),
});

export const ExtractionSchema = z.object({
  people: z.array(z.string().trim().min(1)).max(100),
  organizations: z.array(z.string().trim().min(1)).max(100),
  locations: z.array(z.string().trim().min(1)).max(100),
  keyFacts: z.array(z.string().trim().min(1).max(2000)).min(1).max(100),
  dates: z.array(z.string().trim().min(1)).max(100),
});

export type SummaryResult = z.infer<typeof SummarySchema>;
export type ExtractionResult = z.infer<typeof ExtractionSchema>;

export const SummaryJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    keyPoints: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
    tone: { type: 'string', enum: ['formal', 'casual', 'technical', 'neutral'] },
  },
  required: ['summary', 'keyPoints', 'tone'],
  additionalProperties: false,
};

export const ExtractionJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    people: { type: 'array', items: { type: 'string' }, maxItems: 100 },
    organizations: { type: 'array', items: { type: 'string' }, maxItems: 100 },
    locations: { type: 'array', items: { type: 'string' }, maxItems: 100 },
    keyFacts: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
    dates: { type: 'array', items: { type: 'string' }, maxItems: 100 },
  },
  required: ['people', 'organizations', 'locations', 'keyFacts', 'dates'],
  additionalProperties: false,
};

export function formatZodErrors(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
}
