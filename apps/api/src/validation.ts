import { z } from "zod";

const shortText = z.string().max(10_000);
const id = z.string().min(1).max(128);
const fact = z.object({ id, sourceType: z.enum(["user", "import", "generated"]), sourceLabel: z.string().max(300).optional(), confidence: z.enum(["high", "medium", "low"]) });
const bullet = fact.extend({ text: shortText, sourceFactIds: z.array(id).max(30) });

export const profileSchema = z.object({
  schemaVersion: z.literal(1),
  id,
  updatedAt: z.string().max(80),
  contact: z.object({
    fullName: z.string().max(300), email: z.string().max(500).optional(), phone: z.string().max(100).optional(), location: z.string().max(300).optional(), website: z.string().max(1_000).optional(),
    links: z.array(z.object({ label: z.string().max(100), url: z.string().max(1_000) })).max(40),
  }),
  headline: z.string().max(500).optional(),
  summary: bullet.optional(),
  skills: z.array(fact.extend({ name: z.string().max(200), category: z.string().max(200).optional() })).max(300),
  experience: z.array(z.object({ id, title: z.string().max(300), employer: z.string().max(300), location: z.string().max(300).optional(), startDate: z.string().max(80).optional(), endDate: z.string().max(80).optional(), current: z.boolean().optional(), bullets: z.array(bullet).max(100) })).max(100),
  education: z.array(z.object({ id, institution: z.string().max(300), degree: z.string().max(300).optional(), field: z.string().max(300).optional(), startDate: z.string().max(80).optional(), endDate: z.string().max(80).optional(), details: shortText.optional() })).max(100),
  certifications: z.array(fact.extend({ name: z.string().max(300), issuer: z.string().max(300).optional(), date: z.string().max(80).optional() })).max(100),
  projects: z.array(fact.extend({ name: z.string().max(300), details: shortText.optional(), url: z.string().max(1_000).optional() })).max(100),
  customSections: z.array(z.object({ id, title: z.string().max(200), items: z.array(bullet).max(100) })).max(40),
});

export const tailoringRequestSchema = z.object({
  profile: profileSchema,
  jobDescription: z.string().min(20).max(40_000),
  jobTitle: z.string().max(300).optional(),
}).strict();

export const atsRequestSchema = z.object({
  profile: profileSchema,
  jobDescription: z.string().max(40_000).default(""),
}).strict();

export type ValidTailoringRequest = z.infer<typeof tailoringRequestSchema>;
export type ValidAtsRequest = z.infer<typeof atsRequestSchema>;
