import { defineModuleErrors } from "@/core/errors/index.js";

export const ProjectsErrors = defineModuleErrors("PROJECT", {
  PROJECT_INVALID_STATE: {
    status: 409,
    title: "Project in the wrong state",
    detail: "This action isn't allowed in the project's current state.",
  },
  PROJECT_MILESTONES_INCOMPLETE: {
    status: 409,
    title: "Project has pending milestones",
    detail: "Complete every milestone before completing the project.",
  },
  PROJECT_SCHEDULE_LOCKED: {
    status: 409,
    title: "Project terms locked",
    detail: "This project's terms come from its signed contract and can't be changed.",
  },
  PROJECT_MILESTONE_LOCKED: {
    status: 409,
    title: "Milestone locked",
    detail: "A completed milestone, and the terms it was completed under, can't be changed.",
  },
  PROJECT_MILESTONE_INVOICED: {
    status: 409,
    title: "Milestone invoiced",
    detail:
      "An invoiced milestone, and the terms it was invoiced under, can't be changed. Delete or void its invoice first.",
  },
  PROJECT_SCHEDULE_INVALID: {
    status: 422,
    title: "Project schedule invalid",
    detail: "Fix the listed problems in the milestone schedule.",
  },
});
