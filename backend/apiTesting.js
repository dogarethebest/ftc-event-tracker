import ftcApi from "./ftcApiUtilities.js"

console.log(await ftcApi.getTeamEvents(32419));
console.log(await ftcApi.getQualTeamSchedule("USCHSWDQ",32419));
