import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CustomersService } from './customers.service.js';
import { ApiCreateCustomer, ApiCustomers, ApiGetCustomer, ApiListCustomers, ApiUpdateCustomer } from './customers.swagger.js';
import { CreateCustomerDto } from './dto/create-customer.dto.js';
import { ListCustomersQueryDto } from './dto/list-customers-query.dto.js';
import { UpdateCustomerDto } from './dto/update-customer.dto.js';

@ApiCustomers()
@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Post()
  @ApiCreateCustomer()
  create(@Body() dto: CreateCustomerDto) {
    return this.customersService.create(dto);
  }

  @Get()
  @ApiListCustomers()
  list(@Query() query: ListCustomersQueryDto) {
    return this.customersService.list(query);
  }

  @Get(':id')
  @ApiGetCustomer()
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.customersService.getById(id);
  }

  @Patch(':id')
  @ApiUpdateCustomer()
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCustomerDto) {
    return this.customersService.update(id, dto);
  }
}
