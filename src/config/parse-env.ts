import { z } from "zod";

export const parseEnv = <T extends z.ZodObject<z.ZodRawShape>>(
  schema: T,
  label: string,
  source: Record<string, unknown> = process.env,
): z.infer<T> => {
  const parsed = schema.safeParse(source);

  if (!parsed.success) {
    console.error(`❌ Invalid environment variables (${label}):\n`);

    const tree = z.treeifyError(parsed.error);

    for (const [key, node] of Object.entries(tree.properties ?? {})) {
      if (node?.errors.length) {
        console.error(`  ${key}: ${node.errors.join(", ")}`);
      }
    }

    console.error("\nCheck your .env file against .env.example\n");
    process.exit(1);
  }

  return parsed.data;
};
