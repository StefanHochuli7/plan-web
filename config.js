// Plan für Windows: Verbindung zu iCloud.
// apiToken: aus der CloudKit-Konsole (Container iCloud.ch.stefanhochuli.plan, «Tokens & Keys», «New API Token»).
// Ein API-Schlüssel für CloudKit JS ist für Webseiten gedacht und darf im Seitencode stehen;
// er gibt ohne Anmeldung mit der Apple-ID keinen Zugriff auf private Daten.
window.PLAN_CONFIG = {
  container: 'iCloud.ch.stefanhochuli.plan',
  // Die Apps laufen fest auf Development (docs/SPEC.md, Abschnitt 4).
  environment: 'development',
  apiToken: '2a45adecb4a095246ad5361de569dad74c06651b2c55c69db068a0e0b6fe01d7',
};
