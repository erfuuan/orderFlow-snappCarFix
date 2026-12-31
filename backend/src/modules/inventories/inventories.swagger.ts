import { applyDecorators } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

export const ApiInventories = () => applyDecorators(ApiTags('inventories'));
