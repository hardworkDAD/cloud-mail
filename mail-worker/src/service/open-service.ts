import { and, asc, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { db, env, kv } from '../hono/context';
import email from '../entity/email';
import type { OpenEmailListDto, OpenGenTokenDto } from '../entity/dto/open';
import { isDel } from '../const/entity-const';
import KvConst from '../const/kv-const';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';
import userService from './user-service';
import cryptoUtils from '../utils/crypto-utils';

const FORBIDDEN_EMAIL_CHARS_RE = /[%_\\'"`\s\x00-\x1f\x7f]/;
const encoder = new TextEncoder();

async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
	const [hashA, hashB] = await Promise.all([
		crypto.subtle.digest('SHA-256', encoder.encode(a)),
		crypto.subtle.digest('SHA-256', encoder.encode(b))
	]);
	const bytesA = new Uint8Array(hashA);
	const bytesB = new Uint8Array(hashB);
	let diff = 0;
	for (let i = 0; i < bytesA.length; i++) {
		diff |= bytesA[i] ^ bytesB[i];
	}
	return diff === 0;
}

function normalizeExactEmail(raw: string): string {
	const clean = raw.trim().toLowerCase();
	if (!clean || clean.length > 254 || FORBIDDEN_EMAIL_CHARS_RE.test(clean)) {
		throw new BizError(t('invalidParams'), 400);
	}
	const parts = clean.split('@');
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		throw new BizError(t('invalidParams'), 400);
	}
	return clean;
}

export function recipientJsonMatchesEmail(rawRecipient: string | null | undefined, targetEmail: string): boolean {
	if (!rawRecipient) {
		return false;
	}
	try {
		const parsed: unknown = JSON.parse(rawRecipient);
		if (!Array.isArray(parsed)) {
			return false;
		}
		return parsed.some(
			(entry): boolean =>
				Boolean(entry) &&
				typeof entry === 'object' &&
				String((entry as { address?: unknown }).address ?? '').trim().toLowerCase() === targetEmail
		);
	} catch {
		return false;
	}
}

const openService = {

	async verifyPublicToken(providedToken: string | undefined): Promise<boolean> {
		if (!providedToken) {
			return false;
		}
		const storedToken = await kv().get(KvConst.PUBLIC_KEY);
		if (!storedToken) {
			return false;
		}
		return timingSafeEqualStr(providedToken, storedToken);
	},

	async emailList(params: OpenEmailListDto) {
		const {
			toEmail,
			hubEmail,
			recipient,
			sendEmail,
			sendName,
			subject,
			content,
			timeSort,
			num,
			size,
			type,
			isDel: isDelParam
		} = params;

		const cleanRecipient = recipient ? normalizeExactEmail(recipient) : '';
		const cleanHubEmail = hubEmail ? normalizeExactEmail(hubEmail) : '';
		const cleanToEmail = toEmail ? normalizeExactEmail(toEmail) : '';

		const conditions: SQL[] = [];

		if (cleanRecipient) {
			const quotedRecipient = `"${cleanRecipient}"`;
			if (cleanHubEmail) {
				const cond = or(
					and(
						sql`${email.toEmail} COLLATE NOCASE = ${cleanHubEmail}`,
						sql`instr(LOWER(${email.recipient}), ${quotedRecipient}) > 0`
					),
					sql`${email.toEmail} COLLATE NOCASE = ${cleanRecipient}`
				);
				if (cond) conditions.push(cond);
			} else if (cleanToEmail) {
				const cond = and(
					sql`${email.toEmail} COLLATE NOCASE = ${cleanToEmail}`,
					sql`instr(LOWER(${email.recipient}), ${quotedRecipient}) > 0`
				);
				if (cond) conditions.push(cond);
			} else {
				const cond = or(
					sql`${email.toEmail} COLLATE NOCASE = ${cleanRecipient}`,
					sql`instr(LOWER(${email.recipient}), ${quotedRecipient}) > 0`
				);
				if (cond) conditions.push(cond);
			}
		} else if (cleanToEmail) {
			conditions.push(sql`${email.toEmail} COLLATE NOCASE = ${cleanToEmail}`);
		}

		if (sendEmail) {
			conditions.push(sql`instr(LOWER(${email.sendEmail}), LOWER(${sendEmail})) > 0`);
		}

		if (sendName) {
			conditions.push(sql`instr(LOWER(${email.name}), LOWER(${sendName})) > 0`);
		}

		if (subject) {
			conditions.push(sql`instr(LOWER(${email.subject}), LOWER(${subject})) > 0`);
		}

		if (content) {
			conditions.push(sql`instr(LOWER(${email.content}), LOWER(${content})) > 0`);
		}

		if (type !== undefined) {
			conditions.push(eq(email.type, type));
		}

		if (isDelParam !== undefined) {
			conditions.push(eq(email.isDel, isDelParam));
		}

		const offset = (num - 1) * size;
		const fetchSize = cleanRecipient ? Math.min(size * 2, 100) : size;

		const whereClause =
			conditions.length === 1
				? conditions[0]
				: conditions.length > 1
					? and(...conditions)
					: undefined;

		const rows = await db().select({
			emailId: email.emailId,
			sendEmail: email.sendEmail,
			sendName: email.name,
			subject: email.subject,
			toEmail: email.toEmail,
			toName: email.toName,
			recipient: email.recipient,
			type: email.type,
			createTime: email.createTime,
			content: email.content,
			text: email.text,
			isDel: email.isDel
		}).from(email)
			.where(whereClause)
			.orderBy(timeSort === 'asc' ? asc(email.emailId) : desc(email.emailId))
			.limit(fetchSize)
			.offset(offset)
			.all();

		if (!cleanRecipient) {
			return rows;
		}

		// Defense-in-depth exact JSON recipient address verification.
		const verified = rows.filter((row) => {
			const rowTo = String(row.toEmail ?? '').trim().toLowerCase();
			if (cleanHubEmail) {
				return (
					rowTo === cleanRecipient ||
					(rowTo === cleanHubEmail && recipientJsonMatchesEmail(row.recipient, cleanRecipient))
				);
			}
			if (cleanToEmail) {
				return rowTo === cleanToEmail && recipientJsonMatchesEmail(row.recipient, cleanRecipient);
			}
			return rowTo === cleanRecipient || recipientJsonMatchesEmail(row.recipient, cleanRecipient);
		});

		return verified.slice(0, size);
	},

	async genToken(params: OpenGenTokenDto) {
		await this.verifyAdminUser(params);
		const uuid = uuidv4();
		await kv().put(KvConst.PUBLIC_KEY, uuid);
		return { token: uuid };
	},

	async verifyAdminUser(params: OpenGenTokenDto) {
		const { email: loginEmail, password } = params;
		const adminEmail = env().admin?.trim().toLowerCase() ?? '';
		if (!adminEmail || loginEmail.trim().toLowerCase() !== adminEmail) {
			throw new BizError(t('notAdmin'));
		}

		const userRow = await userService.selectByEmailIncludeDel(loginEmail.trim());
		if (!userRow || userRow.isDel === isDel.DELETE) {
			throw new BizError(t('notExistUser'));
		}

		const valid = await cryptoUtils.verifyPassword(password, userRow.salt, userRow.password);
		if (!valid) {
			throw new BizError(t('IncorrectPwd'));
		}
	}
};

export default openService;
