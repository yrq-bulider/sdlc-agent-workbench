import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { AnswerQuestionSchema } from '../domain/schemas';
import { parseBody, parseParams } from '../lib/validation';

const QuestionParams = z.object({ id: z.string().min(1) });

export async function questionRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.post('/api/questions/:id/answer', async (request) => {
    const { id } = parseParams(QuestionParams, request.params);
    const body = parseBody(AnswerQuestionSchema, request.body);
    const result = ctx.orchestrator.answerQuestion(id, body);
    return {
      ...result,
      stageDetail: ctx.orchestrator.getStageDetail(result.question.projectId, result.question.stageKey),
    };
  });
}
