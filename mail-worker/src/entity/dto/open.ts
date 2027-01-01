import { z } from 'zod';

export const openGenTokenDto = z.object({
	email: z.string().trim().min(1).max(320),
	password: z.string().min(1).max(200)
});

export const openEmailListDto = z.object({
	toEmail: z.string().trim().max(320).optional(),
	hubEmail: z.string().trim().max(320).optional(),
	recipient: z.string().trim().max(320).optional(),
	sendEmail: z.string().trim().max(320).optional(),
	sendName: z.string().trim().max(200).optional(),
	subject: z.string().trim().max(500).optional(),
	content: z.string().trim().max(500).optional(),
	timeSort: z.enum(['asc', 'desc']).optional().default('desc'),
	num: z.coerce.number().int().min(1).max(1000).optional().default(1),
	size: z.coerce.number().int().min(1).max(100).optional().default(20),
	type: z.coerce.number().int().optional(),
	isDel: z.coerce.number().int().optional()
});

export type OpenGenTokenDto = z.infer<typeof openGenTokenDto>;
export type OpenEmailListDto = z.infer<typeof openEmailListDto>;
