import ftcApi from "./ftcApiUtilities.js";

console.log(await ftcApi.getTeamEvents(32419));
const schedule = await ftcApi.getQualTeamSchedule("USCHSWDQ", 32419);


console.dir(schedule, { depth: null });