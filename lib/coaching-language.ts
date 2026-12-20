export type CoachingLanguage = "en" | "fr";

export function coachingLanguage(value: unknown): CoachingLanguage {
  return value === "fr" ? "fr" : "en";
}

export const FRENCH_COACH_GREETING =
  "Bonjour. Sur quelle situation professionnelle aimeriez-vous prendre du recul aujourd’hui ?";

export const FRENCH_COACH_INSTRUCTION =
  "Menez le coaching en français et vouvoyez la personne. Pour chaque plan, énoncez chaque proposition sous la forme « Action 1 : [action], échéance : AAAA-MM-JJ », puis demandez « Confirmez-vous ce plan ? ». Ne présumez jamais l’accord et ne transférez rien sans confirmation claire. Appliquez les mêmes limites de sécurité et de confidentialité dans les deux langues.";

export function isFrenchPlanAssent(value: string) {
  const text = value.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[.!…]+$/, "");
  return /^(?:(?:oui|d'accord)[,\s]+)?(?:oui|d'accord|je confirme(?: (?:le|ce) plan)?|j'accepte(?: (?:le|ce) plan)?|ça me convient)(?:[,\s]+merci)?$/.test(text);
}

/** Translate reserved headings and fixed questions for display, not stored plan parsing. */
export function frenchCoachingDisplay(text: string) {
  return text.replace(/^(\s*#{1,6}\s*)Reflection\s*$/gim, "$1Réflexion")
    .replace(/^(\s*#{1,6}\s*)Focus Plan\s*$/gim, "$1Plan d’action")
    .replace(/^(\s*#{1,6}\s*)First Step\s*$/gim, "$1Première étape")
    .replace(/, due: /gi, ", échéance : ")
    .replace("Do you want the actions to be transferred to the Action Hub?", "Souhaitez-vous transférer les actions dans votre espace de suivi ?")
    .replace("Would you like me to create a coaching plan for you?", "Souhaitez-vous que je vous propose un plan d’action ?")
    .replace("Does this action plan work for you? Check the dates, and if you're happy I'll move it to the Action Hub, where you can edit them and add each action to your calendar.",
      "Ce plan d’action vous convient-il ? Vérifiez les dates, puis confirmez pour retrouver les actions dans votre espace de suivi et, si vous le souhaitez, les ajouter à votre calendrier.");
}
