// 创建和打开两个开关（SS-10）。Worker 和静态的 /status.json 读的是同一个文件，不会一个开一个关。
import status from "../public/status.json" with { type: "json" };

export interface Switches {
  create: boolean;
  open: boolean;
}

export const deployedSwitches: Switches = { create: status.create === true, open: status.open === true };
