import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('API');
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      res
        .status(error.getStatus())
        .json(typeof error.getResponse() === 'string' ? { message: error.getResponse() } : error.getResponse());
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      const status = error.code === 'P2025' ? 404 : error.code === 'P2002' ? 409 : 400;
      res.status(status).json({
        message:
          status === 404
            ? 'Record not found'
            : status === 409
              ? 'A record with this identifier already exists'
              : 'Invalid record relationship',
      });
      return;
    }
    this.logger.error(error instanceof Error ? error.stack : String(error));
    res.status(500).json({ message: 'Unexpected server error' });
  }
}
