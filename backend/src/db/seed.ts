import { buildApp } from '../app';

async function main(): Promise<void> {
  const { app, ctx } = await buildApp({ logger: false });

  try {
    const existing = ctx.projects.list().find((project) => project.name === '在线考试系统');
    if (existing) {
      console.log(`项目已存在：${existing.id}`);
      console.log(`查看详情：GET /api/projects/${existing.id}`);
      return;
    }

    const project = ctx.projects.create({
      name: '在线考试系统',
      oneLiner: '面向高校课程的在线组卷、考试作答、自动判分与成绩分析平台。',
      goals: ['完成组卷到成绩发布的核心闭环', '支持教师监考与主观题人工批阅', '形成可演示的软件工程文档包'],
      constraints: {
        tech: 'React + Node.js + SQLite',
        team: '3 人课程小组',
        period: '3 周',
        exam: '客观题自动判分，主观题人工批阅',
      },
      glossary: {
        试卷: '由若干题目组成的考试内容集合',
        考试: '考生在指定时间段内对一份试卷的作答过程',
        阅卷: '对主观题答案的人工评分',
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
