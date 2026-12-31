import { applyDecorators } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

export const ApiOrderEvents = () => applyDecorators(ApiTags('order-events'));
