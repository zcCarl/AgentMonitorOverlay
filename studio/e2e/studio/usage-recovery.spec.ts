import {expect,test} from "@playwright/test";
import {launchStudio,screenshot} from "../support/studio.js";
test("usage recovery previews without inventing history and dark settings remain usable",async()=>{
  const studio=await launchStudio();try{
    await studio.api("PUT","/api/settings",{experimentalFeatures:["agent-governance"]});
    await studio.page.getByRole("button",{name:"设置",exact:true}).click();
    const dialog=studio.page.getByRole("dialog",{name:"设置",exact:true});
    await dialog.getByRole("radio",{name:"深色",exact:true}).click();
    await dialog.getByRole("tab",{name:"测试功能",exact:true}).click();
    await dialog.getByTestId("agent-governance-details").click();
    await dialog.getByRole("button",{name:"预览历史用量修复",exact:true}).click();
    await expect(dialog.getByTestId("usage-recovery-preview")).toContainText("可匹配 0 轮");
    await expect(dialog.getByRole("button",{name:"应用这次修复",exact:true})).toBeDisabled();
    await screenshot(studio.app,"studio","agent-governance-recovery-dark",studio.page);
  }finally{await studio.close();}
});
