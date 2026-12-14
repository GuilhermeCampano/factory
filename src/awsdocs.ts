// The AWS guidance server the Planner and Reviewer may use (`aws-docs` in src/crew.ts): AWS's own MCP proxy pointed at the
// AWS MCP Server's documentation search, page reader and skills (`retrieve_skill`), read-only and with no AWS credentials.
// Pure, so the tests import it without a repo.

/** The pinned proxy (PyPI `mcp-proxy-for-aws`, run with uvx). Move it in a reviewed PR, not with `@latest`. */
export const AWS_PROXY = 'mcp-proxy-for-aws@2.0.1';
export const AWS_MCP_ENDPOINT = 'https://aws-mcp.us-east-1.api.aws/mcp';

export const AWS_DOCS_ARGS = [AWS_PROXY, AWS_MCP_ENDPOINT, '--skip-auth', '--read-only', '--disable-telemetry'];

/**
 * What the server may be started with. `--skip-auth` sends unsigned requests (documentation and skills need no sign-in);
 * `--read-only` drops every tool that could run in an account (`run_script`, `get_presigned_url`). The empty credential
 * and config files, and no instance-metadata lookup, keep a learner's `~/.aws` and the machine's role out of it: the proxy
 * signs a request when it finds credentials, even with `--skip-auth`. No `AWS_PROFILE`, no keys.
 */
export const AWS_DOCS_ENV = {
  AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
  AWS_CONFIG_FILE: '/dev/null',
  AWS_EC2_METADATA_DISABLED: 'true',
};

/** The tools the server serves with `--read-only`: reference text and region facts, nothing that touches an account. */
export const AWS_DOCS_TOOLS = [
  'aws___search_documentation',
  'aws___read_documentation',
  'aws___retrieve_skill',
  'aws___list_regions',
  'aws___get_regional_availability',
  'aws___get_tasks',
] as const;

/** The `aws-docs` entry of the crew's MCP registry (src/crew.ts). */
export const awsDocsServer = () => ({
  type: 'stdio' as const,
  command: 'uvx',
  args: [...AWS_DOCS_ARGS],
  env: { ...AWS_DOCS_ENV },
});
