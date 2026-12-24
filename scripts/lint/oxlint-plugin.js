const isDate = (node) => node.type === "Identifier" && node.name === "Date";

const noSystemTime = {
  create: (context) => {
    const report = (node) =>
      context.report({ node, message: "Use the injected Clock, so tests can control time." });
    return {
      NewExpression: (node) => {
        if (isDate(node.callee) && node.arguments.length === 0) report(node);
      },
      CallExpression: ({ callee }) => {
        if (
          callee.type === "MemberExpression" &&
          isDate(callee.object) &&
          callee.property.name === "now"
        ) {
          report(callee);
        }
      },
    };
  },
};

const plugin = { meta: { name: "lanx" }, rules: { "no-system-time": noSystemTime } };

export default plugin;
