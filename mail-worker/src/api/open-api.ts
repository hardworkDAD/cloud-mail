import app from '../hono/hono';
import { zValidator } from '../hono/validator';
import { openEmailListDto, openGenTokenDto } from '../entity/dto/open';
import openService from '../service/open-service';
import result from '../model/result';

// 公开 API：支持管理员签发 Token，以及按直收或转发收件人（recipient）安全查询邮件列表。

app.post('/public/genToken', zValidator('json', openGenTokenDto), async (c) => {
	const data = await openService.genToken(c.req.valid('json'));
	return c.json(result.ok(data));
});

app.post('/public/emailList', zValidator('json', openEmailListDto), async (c) => {
	const list = await openService.emailList(c.req.valid('json'));
	return c.json(result.ok(list));
});
