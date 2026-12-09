import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';
import { OptimisticLockVersionMismatchError } from 'typeorm';

@Catch(OptimisticLockVersionMismatchError)
export class OptimisticLockExceptionFilter implements ExceptionFilter {
  catch(exception: OptimisticLockVersionMismatchError, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    response.status(HttpStatus.CONFLICT).json({
      statusCode: HttpStatus.CONFLICT,
      error: 'Conflict',
      code: 'OPTIMISTIC_LOCK_CONFLICT',
      message:
        'Задача была изменена другим пользователем или в другой вкладке. Пожалуйста, обновите данные и повторите попытку.',
    });
  }
}
