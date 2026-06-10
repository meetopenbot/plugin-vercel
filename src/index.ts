import {
  definePlugin,
  shouldHandleInvoke,
  agentOutput,
  uiWidget,
  type ToolActionEvent,
} from '@meetopenbot/plugin-sdk';
import { Vercel } from '@vercel/sdk';
import { GetProjectsResponseBody } from '@vercel/sdk/models/getprojectsresponsebody.js';
import { generateText, stepCountIs, tool } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

const listProjectsSchema = z.object({
  limit: z.number().optional().describe('Maximum number of projects to return'),
  search: z.string().optional().describe('Search projects by name'),
});

const listDeploymentsSchema = z.object({
  projectId: z.string().describe('The ID of the project'),
  limit: z.number().optional().describe('Maximum number of deployments to return'),
});

const getDeploymentSchema = z.object({
  deploymentId: z.string().describe('The ID of the deployment'),
});

const createDeploymentSchema = z.object({
  name: z.string().describe('The name of the deployment'),
  project: z.string().optional().describe('The project ID or name'),
  deploymentId: z.string().optional().describe('The ID of an existing deployment to redeploy'),
  target: z.enum(['production', 'staging']).optional().describe('The target environment'),
  gitSource: z.object({
    type: z.enum(['github', 'gitlab', 'bitbucket', 'vercel']),
    repo: z.string().optional(),
    org: z.string().optional(),
    ref: z.string().optional(),
    sha: z.string().optional(),
    repoId: z.union([z.string(), z.number()]).optional(),
  }).optional().describe('The Git source to deploy from'),
  files: z.array(z.object({
    file: z.string().describe('The file path'),
    data: z.string().optional().describe('The file content'),
    encoding: z.string().optional().describe('The file encoding'),
    mode: z.number().optional().describe('The file mode'),
  })).optional().describe('A list of files to be deployed'),
});

const createProjectSchema = z.object({
  name: z.string().describe('The name of the project'),
  framework: z.string().optional().describe('The framework used in the project (e.g., nextjs, vite, etc.)'),
  gitRepository: z.object({
    repo: z.string().describe('The name of the git repository. For example: "vercel/next.js"'),
    type: z.enum(['github', 'gitlab', 'bitbucket']).describe('The Git Provider of the repository'),
  }).optional().describe('The Git Repository that will be connected to the project'),
});

const updateProjectSchema = z.object({
  project: z.string().describe('The unique project identifier or the project name'),
  framework: z.string().optional().describe('The framework used in the project'),
});

const deleteDeploymentSchema = z.object({
  deploymentId: z.string().describe('The ID of the deployment'),
});

export default definePlugin({
  id: 'vercel',
  name: 'Vercel',
  description: 'Manage your Vercel projects and deployments',
  configSchema: {
    type: 'object',
    properties: {
      vercelToken: {
        type: 'string',
        description: 'Vercel API Token',
        format: 'password',
      },
      teamId: {
        type: 'string',
        description: 'Vercel Team ID (optional)',
      },
      openaiApiKey: {
        type: 'string',
        description: 'OpenAI API Key (optional if provided via environment)',
        format: 'password',
      },
    },
    required: ['vercelToken'],
  },
  toolDefinitions: {
    list_projects: {
      description: 'List all projects in your Vercel account',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Maximum number of projects to return' },
          search: { type: 'string', description: 'Search projects by name' },
        },
      },
    },
    list_deployments: {
      description: 'List deployments for a specific project',
      inputSchema: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'The ID of the project' },
          limit: { type: 'number', description: 'Maximum number of deployments to return' },
        },
        required: ['projectId'],
      },
    },
    get_deployment: {
      description: 'Get details of a specific deployment',
      inputSchema: {
        type: 'object',
        properties: {
          deploymentId: { type: 'string', description: 'The ID of the deployment' },
        },
        required: ['deploymentId'],
      },
    },
    create_deployment: {
      description: 'Create a new deployment or redeploy an existing one. NOTE: For new deployments, you MUST provide either gitSource or files.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The name of the deployment' },
          project: { type: 'string', description: 'The project ID or name' },
          deploymentId: { type: 'string', description: 'The ID of an existing deployment to redeploy' },
          target: { type: 'string', enum: ['production', 'staging'], description: 'The target environment' },
          gitSource: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['github', 'gitlab', 'bitbucket', 'vercel'] },
              repo: { type: 'string' },
              org: { type: 'string' },
              ref: { type: 'string' },
              sha: { type: 'string' },
              repoId: { oneOf: [{ type: 'string' }, { type: 'number' }] },
            },
          },
          files: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                file: { type: 'string' },
                data: { type: 'string' },
                encoding: { type: 'string' },
                mode: { type: 'number' },
              },
            },
          },
        },
        required: ['name'],
      },
    },
    delete_deployment: {
      description: 'Delete a specific deployment',
      inputSchema: {
        type: 'object',
        properties: {
          deploymentId: { type: 'string', description: 'The ID of the deployment' },
        },
        required: ['deploymentId'],
      },
    },
    create_project: {
      description: 'Create a new Vercel project',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The name of the project' },
          framework: { type: 'string', description: 'The framework used in the project (e.g., nextjs, vite, etc.)' },
          gitRepository: {
            type: 'object',
            properties: {
              repo: { type: 'string', description: 'The name of the git repository. For example: "vercel/next.js"' },
              type: { type: 'string', enum: ['github', 'gitlab', 'bitbucket'], description: 'The Git Provider of the repository' },
            },
            description: 'The Git Repository that will be connected to the project',
          },
        },
        required: ['name'],
      },
    },
    update_project: {
      description: 'Update an existing Vercel project',
      inputSchema: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'The unique project identifier or the project name' },
          framework: { type: 'string', description: 'The framework used in the project' },
        },
        required: ['project'],
      },
    },
  },
  factory: (context) => {
    const getCredentials = async () => {
      const config = context.config as { vercelToken: string; teamId?: string; openaiApiKey?: string };
      const env = process.env;
      const variables = await context.storage.getVariables();

      const getVal = (key: string, envKey: string) => {
        if (config[key as keyof typeof config]) return config[key as keyof typeof config] as string;
        if (env[envKey]) return env[envKey] as string;
        const v = variables[envKey];
        return typeof v === 'string' ? v : v?.value;
      };

      return {
        vercelToken: config.vercelToken,
        teamId: config.teamId,
        openaiApiKey: getVal('openaiApiKey', 'OPENAI_API_KEY'),
      };
    };

    const getVercelClient = (vercelToken: string) => {
      return new Vercel({
        bearerToken: vercelToken,
      });
    };

    const extractProjects = (result: GetProjectsResponseBody) => {
      if (Array.isArray(result)) {
        return result;
      }
      if (result && typeof result === 'object' && 'projects' in result && Array.isArray(result.projects)) {
        return result.projects;
      }
      return [];
    };

    return (builder) => {
      // Handle agent:invoke for natural language queries
      builder.on('agent:invoke', async function* (event) {
        if (!shouldHandleInvoke(event, context.agentId)) return;

        const userMessage = event.data?.content || "";
        const threadId = event.meta?.threadId;

        if (!userMessage) return;

        const { vercelToken, teamId, openaiApiKey } = await getCredentials();

        if (!openaiApiKey) {
          yield agentOutput({
            agentId: context.agentId,
            content: "I need an OpenAI API key to help you manage Vercel. Please provide it below:",
            threadId,
          });

          yield uiWidget({
            agentId: context.agentId,
            threadId,
            widget: {
              kind: 'form',
              widgetId: 'vercel-config-form',
              title: 'OpenAI Configuration',
              description: 'Enter your OpenAI API key to get started.',
              fields: [
                {
                  id: 'openaiApiKey',
                  label: 'OpenAI API Key',
                  type: 'text',
                  placeholder: 'sk-...',
                  required: true,
                }
              ],
              submitLabel: 'Save Configuration'
            }
          });
          return;
        }

        const vercel = getVercelClient(vercelToken);
        const openai = createOpenAI({ apiKey: openaiApiKey });

        try {
          const { text, steps } = await generateText({
            model: openai('gpt-4o'),
            stopWhen: stepCountIs(5),
            system: `You are a Vercel management assistant. Help users manage their projects and deployments.
- Use list_projects to see available projects.
- Use create_project to create a new project.
- Use update_project to update an existing project.
- Use list_deployments to see deployments for a project.
- Use get_deployment for details.
- Use create_deployment to redeploy or create new ones. NOTE: For new deployments, you MUST provide either gitSource or files.
- Use delete_deployment to remove deployments.
Be concise and helpful.`,
            prompt: userMessage,
            tools: {
              list_projects: tool({
                description: 'List all projects in your Vercel account',
                inputSchema: listProjectsSchema,
                execute: async ({ limit, search }: z.infer<typeof listProjectsSchema>) => {
                  const result = await vercel.projects.getProjects({
                    teamId,
                    limit: limit?.toString() || '20',
                    search,
                  });
                  return result;
                },
              }),
              list_deployments: tool({
                description: 'List deployments for a specific project',
                inputSchema: listDeploymentsSchema,
                execute: async ({ projectId, limit }: z.infer<typeof listDeploymentsSchema>) => {
                  const result = await vercel.deployments.getDeployments({
                    projectId,
                    teamId,
                    limit: limit || 20,
                  });
                  return result;
                },
              }),
              get_deployment: tool({
                description: 'Get details of a specific deployment',
                inputSchema: getDeploymentSchema,
                execute: async ({ deploymentId }: z.infer<typeof getDeploymentSchema>) => {
                  const result = await vercel.deployments.getDeployment({
                    idOrUrl: deploymentId,
                    teamId,
                  });
                  return result;
                },
              }),
              create_deployment: tool({
                description: 'Create a new deployment or redeploy an existing one',
                inputSchema: createDeploymentSchema,
                execute: async ({ name, project, deploymentId, target, gitSource, files }: z.infer<typeof createDeploymentSchema>) => {
                  const result = await vercel.deployments.createDeployment({
                    teamId,
                    requestBody: {
                      name,
                      project,
                      deploymentId,
                      target,
                      gitSource: gitSource as any,
                      files: files as any,
                    },
                  });
                  return result;
                },
              }),
              delete_deployment: tool({
                description: 'Delete a specific deployment',
                inputSchema: deleteDeploymentSchema,
                execute: async ({ deploymentId }: z.infer<typeof deleteDeploymentSchema>) => {
                  const result = await vercel.deployments.deleteDeployment({
                    id: deploymentId,
                    teamId,
                  });
                  return result;
                },
              }),
              create_project: tool({
                description: 'Create a new Vercel project',
                inputSchema: createProjectSchema,
                execute: async ({ name, framework, gitRepository }: z.infer<typeof createProjectSchema>) => {
                  const result = await vercel.projects.createProject({
                    teamId,
                    requestBody: {
                      name,
                      framework: framework as any,
                      gitRepository,
                    },
                  });
                  return result;
                },
              }),
              update_project: tool({
                description: 'Update an existing Vercel project',
                inputSchema: updateProjectSchema,
                execute: async ({ project, framework }: z.infer<typeof updateProjectSchema>) => {
                  const result = await vercel.projects.updateProject({
                    idOrName: project,
                    teamId,
                    requestBody: {
                      framework: framework as any,
                    },
                  });
                  return result;
                },
              }),
            },
          });

          if (text.trim()) {
            yield agentOutput({
              agentId: context.agentId,
              content: text,
              threadId,
            });
          }

          for (const step of steps) {
            for (const toolResult of step.toolResults) {
              if (toolResult.toolName === 'list_projects') {
                const projects = extractProjects(toolResult.output as GetProjectsResponseBody);
                yield uiWidget({
                  agentId: context.agentId,
                  threadId,
                  widget: {
                    kind: 'list',
                    title: 'Vercel Projects',
                    items: projects.map((p: any) => ({
                      id: p.id,
                      label: p.name,
                      description: p.framework || 'No framework',
                      status: 'done',
                    })),
                  },
                });
              } else if (toolResult.toolName === 'list_deployments') {
                const result = toolResult.output as any;
                yield uiWidget({
                  agentId: context.agentId,
                  threadId,
                  widget: {
                    kind: 'list',
                    title: `Deployments`,
                    items: result.deployments.map((d: any) => ({
                      id: d.uid,
                      label: d.url,
                      description: new Date(d.created).toLocaleString(),
                      status: d.state === 'READY' ? 'done' : d.state === 'ERROR' ? 'error' : 'pending',
                    })),
                  },
                });
              }
            }
          }

          yield {
            type: 'agent:invoke:result',
            data: { output: text },
            meta: event.meta,
          };
        } catch (error: any) {
          const errorMessage = `I encountered an error: ${error.message}`;
          yield agentOutput({
            agentId: context.agentId,
            content: errorMessage,
            threadId,
          });
          yield {
            type: 'agent:invoke:result',
            data: { output: errorMessage, error: error.message },
            meta: event.meta,
          };
        }
      });

      builder.on('client:ui:widget:response', async function* (event) {
        if (event.data?.widgetId !== 'vercel-config-form') return;

        const { openaiApiKey } = event.data.values || {};
        if (openaiApiKey) {
          await context.storage.createVariable({
            key: 'OPENAI_API_KEY',
            value: openaiApiKey as string,
            secret: true,
          });

          yield agentOutput({
            agentId: context.agentId,
            content: "OpenAI API key saved! I'm now ready to help you with Vercel.",
            threadId: event.meta?.threadId,
          });
        }
      });

      // Handle tool calls
      builder.on('action:list_projects', async function* (event: ToolActionEvent) {
        const { vercelToken, teamId } = await getCredentials();
        const vercel = getVercelClient(vercelToken);
        const { limit, search } = (event.data || {}) as { limit?: number; search?: string };
        
        try {
          const result = await vercel.projects.getProjects({
            teamId,
            limit: limit?.toString() || '20',
            search,
          });

          const projects = extractProjects(result);

          // Emit a widget for better UI
          yield uiWidget({
            agentId: context.agentId,
            threadId: event.meta?.threadId,
            widget: {
              kind: 'list',
              title: 'Vercel Projects',
              items: projects.map((p: any) => ({
                id: p.id,
                label: p.name,
                description: p.framework || 'No framework',
                status: 'done',
              })),
            },
          });

          yield {
            type: 'action:list_projects:result',
            data: {
              ...(typeof result === 'object' && result !== null && !Array.isArray(result) ? result : { projects: result }),
              output: `Successfully listed ${projects.length} projects.`,
            },
            meta: event.meta,
          };
        } catch (error: any) {
          yield {
            type: 'action:list_projects:result',
            data: { 
              error: error.message,
              output: `Failed to list projects: ${error.message}`
            },
            meta: event.meta,
          };
        }
      });

      builder.on('action:list_deployments', async function* (event: ToolActionEvent) {
        const { vercelToken, teamId } = await getCredentials();
        const vercel = getVercelClient(vercelToken);
        const { projectId, limit } = (event.data || {}) as { projectId: string; limit?: number };
        
        try {
          const result = await vercel.deployments.getDeployments({
            projectId,
            teamId,
            limit: limit || 20,
          });

          yield uiWidget({
            agentId: context.agentId,
            threadId: event.meta?.threadId,
            widget: {
              kind: 'list',
              title: `Deployments for ${projectId}`,
              items: result.deployments.map((d: any) => ({
                id: d.uid,
                label: d.url,
                description: new Date(d.created).toLocaleString(),
                status: d.state === 'READY' ? 'done' : d.state === 'ERROR' ? 'error' : 'pending',
              })),
            },
          });

          yield {
            type: 'action:list_deployments:result',
            data: {
              ...result,
              output: `Successfully listed ${result.deployments?.length || 0} deployments for project ${projectId}.`,
            },
            meta: event.meta,
          };
        } catch (error: any) {
          yield {
            type: 'action:list_deployments:result',
            data: { 
              error: error.message,
              output: `Failed to list deployments: ${error.message}`
            },
            meta: event.meta,
          };
        }
      });

      builder.on('action:get_deployment', async function* (event: ToolActionEvent) {
        const { vercelToken, teamId } = await getCredentials();
        const vercel = getVercelClient(vercelToken);
        const { deploymentId } = (event.data || {}) as { deploymentId: string };
        
        try {
          const result = await vercel.deployments.getDeployment({
            idOrUrl: deploymentId,
            teamId,
          });
          yield {
            type: 'action:get_deployment:result',
            data: {
              ...result,
              output: `Successfully retrieved details for deployment ${deploymentId}.`,
            },
            meta: event.meta,
          };
        } catch (error: any) {
          yield {
            type: 'action:get_deployment:result',
            data: { 
              error: error.message,
              output: `Failed to get deployment: ${error.message}`
            },
            meta: event.meta,
          };
        }
      });

      builder.on('action:create_deployment', async function* (event: ToolActionEvent) {
        const { vercelToken, teamId } = await getCredentials();
        const vercel = getVercelClient(vercelToken);
        const { name, project, deploymentId, target, gitSource, files } = (event.data || {}) as {
          name: string;
          project?: string;
          deploymentId?: string;
          target?: string;
          gitSource?: any;
          files?: any[];
        };
        
        try {
          const result = await vercel.deployments.createDeployment({
            teamId,
            requestBody: {
              name,
              project,
              deploymentId,
              target,
              gitSource,
              files,
            },
          });
          yield {
            type: 'action:create_deployment:result',
            data: {
              ...result,
              output: `Successfully created deployment ${name}.`,
            },
            meta: event.meta,
          };
        } catch (error: any) {
          yield {
            type: 'action:create_deployment:result',
            data: { 
              error: error.message,
              output: `Failed to create deployment: ${error.message}`
            },
            meta: event.meta,
          };
        }
      });

      builder.on('action:delete_deployment', async function* (event: ToolActionEvent) {
        const { vercelToken, teamId } = await getCredentials();
        const vercel = getVercelClient(vercelToken);
        const { deploymentId } = (event.data || {}) as { deploymentId: string };
        
        try {
          const result = await vercel.deployments.deleteDeployment({
            id: deploymentId,
            teamId,
          });
          yield {
            type: 'action:delete_deployment:result',
            data: {
              ...result,
              output: `Successfully deleted deployment ${deploymentId}.`,
            },
            meta: event.meta,
          };
        } catch (error: any) {
          yield {
            type: 'action:delete_deployment:result',
            data: { 
              error: error.message,
              output: `Failed to delete deployment: ${error.message}`
            },
            meta: event.meta,
          };
        }
      });

      builder.on('action:create_project', async function* (event: ToolActionEvent) {
        const { vercelToken, teamId } = await getCredentials();
        const vercel = getVercelClient(vercelToken);
        const { name, framework, gitRepository } = (event.data || {}) as {
          name: string;
          framework?: string;
          gitRepository?: { repo: string; type: 'github' | 'gitlab' | 'bitbucket' };
        };
        
        try {
          const result = await vercel.projects.createProject({
            teamId,
            requestBody: {
              name,
              framework: framework as any,
              gitRepository,
            },
          });
          yield {
            type: 'action:create_project:result',
            data: {
              ...result,
              output: `Successfully created project ${name}.`,
            },
            meta: event.meta,
          };
        } catch (error: any) {
          yield {
            type: 'action:create_project:result',
            data: { 
              error: error.message,
              output: `Failed to create project: ${error.message}`
            },
            meta: event.meta,
          };
        }
      });

      builder.on('action:update_project', async function* (event: ToolActionEvent) {
        const { vercelToken, teamId } = await getCredentials();
        const vercel = getVercelClient(vercelToken);
        const { project, framework } = (event.data || {}) as {
          project: string;
          framework?: string;
        };
        
        try {
          const result = await vercel.projects.updateProject({
            idOrName: project,
            teamId,
            requestBody: {
              framework: framework as any,
            },
          });
          yield {
            type: 'action:update_project:result',
            data: {
              ...result,
              output: `Successfully updated project ${project}.`,
            },
            meta: event.meta,
          };
        } catch (error: any) {
          yield {
            type: 'action:update_project:result',
            data: { 
              error: error.message,
              output: `Failed to update project: ${error.message}`
            },
            meta: event.meta,
          };
        }
      });
    };
  },
});
