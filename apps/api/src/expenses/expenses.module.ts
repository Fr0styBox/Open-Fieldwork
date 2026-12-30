import { Body, Controller, Delete, Get, Header, Module, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { ExpensesService } from './expenses.service';
import { ExpenseReceiptsService } from './expense-receipts.service';
import { RequirePermission } from '../common/permissions';
@ApiTags('Expenses, receipts and reimbursements')
@Controller()
class ExpensesController {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly receipts: ExpenseReceiptsService,
  ) {}
  @Get('expenses') list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.expenses.list(req.actor, query);
  }
  @Post('expenses') create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.expenses.create(req.actor, body);
  }
  @Get('expenses/:id') get(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.expenses.get(req.actor, id);
  }
  @Patch('expenses/:id') edit(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.update(req.actor, id, body);
  }
  @Delete('expenses/:id') remove(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.remove(req.actor, id, body);
  }
  @Get('expenses/:id/history') history(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.expenses.history(req.actor, id);
  }
  @Post('expenses/:id/adjustments') adjustment(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.expenses.create(req.actor, body, id);
  }
  @Get('expense-options') options(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.expenses.options(req.actor, query);
  }
  @Get('expense-codes') codes(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.expenses.codes(req.actor, query);
  }
  @Post('expense-codes') createCode(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.expenses.createCode(req.actor, body);
  }
  @Patch('expense-codes/:id') editCode(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.updateCode(req.actor, id, body);
  }
  @Post('expenses/:id/receipts') receipt(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.receipts.begin(req.actor, id, body);
  }
  @Post('expense-receipts/:id/complete') completeReceipt(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.receipts.complete(req.actor, id, body);
  }
  @Get('expense-receipts/:id/download') downloadReceipt(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.receipts.download(req.actor, id);
  }
  @Delete('expense-receipts/:id') removeReceipt(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.receipts.remove(req.actor, id, body);
  }
  @RequirePermission({ switch: 'reports' })
  @Get('expense-reports')
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.expenses.list(req.actor, query, true);
  }
  @RequirePermission({ switch: 'reports' })
  @Get('expense-reports/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="expense-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.expenses.csv(req.actor, query);
  }
  @Get('payroll-batches') batches(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.expenses.batches(req.actor, query);
  }
  @Get('payroll-batches/:id') batch(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.expenses.batch(req.actor, id);
  }
}
@Module({
  imports: [StorageModule],
  controllers: [ExpensesController],
  providers: [ExpensesService, ExpenseReceiptsService],
})
export class ExpensesModule {}
