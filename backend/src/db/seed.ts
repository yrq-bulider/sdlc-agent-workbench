import { buildApp } from '../app';

async function main(): Promise<void> {
  const { app, ctx } = await buildApp({ logger: false });

  try {
    const existing = ctx.projects.list().find((project) => project.name === '校园二手交易平台');
    if (existing) {
      console.log(`项目已存在：${existing.id}`);
      console.log(`查看详情：GET /api/projects/${existing.id}`);
      return;
    }

    const project = ctx.projects.create({
      name: '校园二手交易平台',
      oneLiner: '面向本校学生的二手商品发布、搜索、下单和模拟支付平台。',
      goals: ['完成商品发布到下单的核心闭环', '支持管理员审核与基础统计', '形成可演示的软件工程文档包'],
      constraints: {
        tech: 'Next.js + Node.js + SQLite',
        team: '3 人课程小组',
        period: '3 周',
        payment: '只做模拟支付，不接真实支付',
      },
      glossary: {
        商品: '学生发布的二手物品',
        订单: '买家对商品发起的购买记录',
        担保交易: '平台暂存资金，确认收货后结算',
      },
    });

    console.log(`已创建项目：${project.name}`);
    console.log(`ID: ${project.id}`);
    console.log(`下一步：POST /api/projects/${project.id}/stages/initiation/run`);
    console.log(`API 文档式调试：先 GET /api/projects/${project.id}`);
  } finally {
    await app.close();
  }
}

void main();
