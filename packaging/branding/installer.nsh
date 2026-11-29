; 0KAY desktop installer customisation.
;
; The desktop app always installs Core, 0kay-pm and the Node runtime. The pages
; let the user drop optional components and choose the local ports.
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "WinMessages.nsh"

; The PATH helpers exist twice: once for the installer and once, with the `un.` prefix the
; uninstaller requires, for removal. The bodies are identical, so each is written once as a
; macro and expanded under both names. A bare `Call` inside the uninstaller is a compile
; error ("Call must be used with function names starting with un."), which is why the
; prefix has to be part of the generated name rather than handled at the call site.

; "1" if the semicolon-separated list contains the entry, "0" otherwise.
; Input: list, entry. Output: "1" or "0".
!macro okayPathHasFunc prefix
Function ${prefix}okayPathHas
  ; Convention: caller pushes list then entry; callee leaves "1" or "0" on the stack.
  ; Everything is restored from the stack in reverse, so no register is restored by hand
  ; and the result cannot be written over by a `Pop`.
  Pop $R8                         ; entry
  Pop $R7                         ; list
  Push $R0
  Push $R1
  Push $R2
  Push $R9
  StrCpy $R0 $R7
  StrCpy $R9 "0"
  okayPathHasNext:
    StrCmp $R0 "" okayPathHasDone
    Call ${prefix}okayPathTakeEntry   ; $R1 = entry text, $R0 = remainder
    StrCmp $R1 $R8 0 okayPathHasNext
      StrCpy $R9 "1"
      Goto okayPathHasDone
  okayPathHasDone:
  ; The result is parked in $R3, which nothing on the saved list occupies. Restoring first
  ; and pushing last is what makes this correct: doing it the other way round restored a
  ; register over the result, and the caller got the original PATH back instead of "0" or
  ; "1" -- which is exactly what the first version did.
  StrCpy $R3 $R9
  Pop $R9
  Pop $R2
  Pop $R1
  Pop $R0
  Push $R3
FunctionEnd
!macroend

; The list with one entry removed. Input: list, entry. Output: list.
!macro okayPathDropFunc prefix
Function ${prefix}okayPathDrop
  ; Caller pushes list then entry; callee leaves the rebuilt list on the stack.
  Pop $R8                         ; entry to drop
  Pop $R7                         ; list
  Push $R0
  Push $R1
  Push $R9
  StrCpy $R9 ""                   ; rebuilt list
  StrCpy $R0 $R7
  okayPathDropNext:
    StrCmp $R0 "" okayPathDropDone
    Call ${prefix}okayPathTakeEntry
    StrCmp $R1 $R8 okayPathDropNext    ; this is the one, leave it out
    StrCmp $R9 "" +3
      StrCpy $R9 "$R9;$R1"
      Goto okayPathDropNext
    StrCpy $R9 "$R1"
    Goto okayPathDropNext
  okayPathDropDone:
  StrCpy $R3 $R9
  Pop $R9
  Pop $R1
  Pop $R0
  Push $R3
FunctionEnd
!macroend

; Split the next path entry off `$R0`: `$R1` gets the text, `$R0` the remainder.
;
; Shared by the two above, which differ only in what they do with each entry. `StrCmp`
; compares case-insensitively, which is right for a Windows path and the reason the test
; walks the list rather than searching it: a substring test would match a prefix of a
; longer entry, and `StrContains` is case sensitive anyway.
!macro okayPathTakeEntryFunc prefix
Function ${prefix}okayPathTakeEntry
  Push $R2
  Push $R3
  ; leading separators belong to no entry
  okayPathTakeSkip:
    StrCmp $R0 "" okayPathTakeEmpty
    StrCpy $R3 $R0 1 0
    StrCmp $R3 ";" 0 okayPathTakeScan
    StrCpy $R0 $R0 "" 1
    Goto okayPathTakeSkip
  okayPathTakeScan:
    StrCpy $R2 -1
    okayPathTakeLoop:
      IntOp $R2 $R2 + 1
      StrCpy $R3 $R0 1 $R2
      StrCmp $R3 "" okayPathTakeSlice
      StrCmp $R3 ";" okayPathTakeSlice
      Goto okayPathTakeLoop
  okayPathTakeSlice:
    StrCpy $R1 $R0 $R2            ; the entry
    StrCpy $R0 $R0 "" $R2         ; remainder from the separator
    StrCpy $R3 $R0 1 0
    StrCmp $R3 ";" 0 +2
      StrCpy $R0 $R0 "" 1         ; drop the separator
    Goto okayPathTakeDone
  okayPathTakeEmpty:
    StrCpy $R1 ""
  okayPathTakeDone:
  Pop $R3
  Pop $R2
FunctionEnd
!macroend

!ifndef BUILD_UNINSTALLER
  Var okayWebUI
  Var okayTUI
  Var okayLIFE
  Var okayMocr
  Var okayAgent
  Var okayPath
  Var okayInstallWebUI
  Var okayInstallTUI
  Var okayInstallLIFE
  Var okayInstallMocr
  Var okayInstallAgent
  Var okayInstallPath
  Var okayTitleFont

  Var okayHTTP
  Var okayGRPC
  Var okayMocrPortField
  Var okayLifePortField
  Var okayAgentPortField
  Var okayHTTPPort
  Var okayGRPCPort
  Var okayMocrPort
  Var okayLifePort
  Var okayAgentPort

  !macro okayPortsDiffer A B
    StrCmp "${A}" "${B}" 0 +3
      MessageBox MB_OK|MB_ICONEXCLAMATION "Ports must be different."
      Abort
  !macroend

  !macro okayValidatePort VALUE
    IntOp $R0 "${VALUE}" + 0
    IntCmp $R0 1 0 okayPortsBad 0
    IntCmp $R0 65535 0 0 okayPortsBad
  !macroend

  !macro okayEnsurePortDefaults
    StrCmp $okayHTTPPort "" 0 +2
      StrCpy $okayHTTPPort "8080"
    StrCmp $okayGRPCPort "" 0 +2
      StrCpy $okayGRPCPort "50051"
    StrCmp $okayMocrPort "" 0 +2
      StrCpy $okayMocrPort "50052"
    StrCmp $okayLifePort "" 0 +2
      StrCpy $okayLifePort "50053"
    StrCmp $okayAgentPort "" 0 +2
      StrCpy $okayAgentPort "50054"
  !macroend

  !macro customPageAfterChangeDir
    Page custom okayComponentsCreate okayComponentsLeave
    Page custom okayPortsCreate okayPortsLeave
  !macroend

  Function okayComponentsCreate
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    CreateFont $okayTitleFont "Segoe UI Semibold" 13 700
    ${NSD_CreateLabel} 0 8u 100% 14u "Components"
    Pop $0
    SendMessage $0 ${WM_SETFONT} $okayTitleFont 1
    SetCtlColors $0 0x6A6A00

    ${NSD_CreateLabel} 0 24u 100% 10u "Core, 0kay-pm and Node are required. Pick what else you want."
    Pop $0

    ${NSD_CreateCheckbox} 0 44u 100% 9u "WebUI - browser interface served by Core"
    Pop $okayWebUI
    ${NSD_Check} $okayWebUI

    ${NSD_CreateCheckbox} 0 57u 100% 9u "Terminal client (0kay, 0kay-tui)"
    Pop $okayTUI
    ${NSD_Check} $okayTUI

    ${NSD_CreateCheckbox} 0 70u 100% 9u "LIFE companion - persona and memory"
    Pop $okayLIFE
    ${NSD_Check} $okayLIFE

    ${NSD_CreateCheckbox} 0 83u 100% 9u "mocr - model gateway"
    Pop $okayMocr
    ${NSD_Check} $okayMocr

    ${NSD_CreateCheckbox} 0 96u 100% 9u "Agent + MCP plugins"
    Pop $okayAgent
    ${NSD_Check} $okayAgent

    ${NSD_CreateCheckbox} 0 110u 100% 9u "Add 0KAY to PATH (0kay, 0kay-tui, 0kay-pm)"
    Pop $okayPath
    ${NSD_Check} $okayPath

    ${NSD_CreateLabel} 0 124u 100% 10u "More plugins can be added later with 0kay-pm."
    Pop $0

    !insertmacro MUI_HEADER_TEXT "Components" "Choose what to install"
    nsDialogs::Show
  FunctionEnd

  Function okayComponentsLeave
    ${NSD_GetState} $okayWebUI $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $okayInstallWebUI "1"
    ${Else}
      StrCpy $okayInstallWebUI "0"
    ${EndIf}

    ${NSD_GetState} $okayTUI $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $okayInstallTUI "1"
    ${Else}
      StrCpy $okayInstallTUI "0"
    ${EndIf}

    ${NSD_GetState} $okayLIFE $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $okayInstallLIFE "1"
    ${Else}
      StrCpy $okayInstallLIFE "0"
    ${EndIf}

    ${NSD_GetState} $okayMocr $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $okayInstallMocr "1"
    ${Else}
      StrCpy $okayInstallMocr "0"
    ${EndIf}

    ${NSD_GetState} $okayAgent $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $okayInstallAgent "1"
    ${Else}
      StrCpy $okayInstallAgent "0"
    ${EndIf}

    ${NSD_GetState} $okayPath $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $okayInstallPath "1"
    ${Else}
      StrCpy $okayInstallPath "0"
    ${EndIf}
  FunctionEnd

  Function okayPortsCreate
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    CreateFont $okayTitleFont "Segoe UI Semibold" 13 700
    ${NSD_CreateLabel} 0 8u 100% 14u "Ports"
    Pop $0
    SendMessage $0 ${WM_SETFONT} $okayTitleFont 1
    SetCtlColors $0 0x6A6A00

    ${NSD_CreateLabel} 0 24u 100% 10u "Choose local ports. The WebUI uses the Core HTTP port."
    Pop $0

    ${NSD_CreateLabel} 0 42u 70u 9u "Core HTTP"
    Pop $0
    StrCpy $R0 "8080"
    StrCmp $okayHTTPPort "" +2 0
    StrCpy $R0 $okayHTTPPort
    ${NSD_CreateText} 80u 41u 42u 11u "$R0"
    Pop $okayHTTP

    ${NSD_CreateLabel} 0 60u 70u 9u "Core gRPC"
    Pop $0
    StrCpy $R0 "50051"
    StrCmp $okayGRPCPort "" +2 0
    StrCpy $R0 $okayGRPCPort
    ${NSD_CreateText} 80u 59u 42u 11u "$R0"
    Pop $okayGRPC

    ${NSD_CreateLabel} 0 78u 70u 9u "mocr gRPC"
    Pop $0
    StrCpy $R0 "50052"
    StrCmp $okayMocrPort "" +2 0
    StrCpy $R0 $okayMocrPort
    ${NSD_CreateText} 80u 77u 42u 11u "$R0"
    Pop $okayMocrPortField

    ${NSD_CreateLabel} 0 96u 70u 9u "LIFE gRPC"
    Pop $0
    StrCpy $R0 "50053"
    StrCmp $okayLifePort "" +2 0
    StrCpy $R0 $okayLifePort
    ${NSD_CreateText} 80u 95u 42u 11u "$R0"
    Pop $okayLifePortField

    ${NSD_CreateLabel} 0 114u 70u 9u "Agent gRPC"
    Pop $0
    StrCpy $R0 "50054"
    StrCmp $okayAgentPort "" +2 0
    StrCpy $R0 $okayAgentPort
    ${NSD_CreateText} 80u 113u 42u 11u "$R0"
    Pop $okayAgentPortField

    !insertmacro MUI_HEADER_TEXT "Ports" "Choose local ports"
    nsDialogs::Show
  FunctionEnd

  Function okayPortsLeave
    ${NSD_GetText} $okayHTTP $okayHTTPPort
    ${NSD_GetText} $okayGRPC $okayGRPCPort
    ${NSD_GetText} $okayMocrPortField $okayMocrPort
    ${NSD_GetText} $okayLifePortField $okayLifePort
    ${NSD_GetText} $okayAgentPortField $okayAgentPort

    !insertmacro okayEnsurePortDefaults
    !insertmacro okayValidatePort $okayHTTPPort
    !insertmacro okayValidatePort $okayGRPCPort
    !insertmacro okayValidatePort $okayMocrPort
    !insertmacro okayValidatePort $okayLifePort
    !insertmacro okayValidatePort $okayAgentPort

    !insertmacro okayPortsDiffer $okayHTTPPort $okayGRPCPort
    !insertmacro okayPortsDiffer $okayHTTPPort $okayMocrPort
    !insertmacro okayPortsDiffer $okayHTTPPort $okayLifePort
    !insertmacro okayPortsDiffer $okayHTTPPort $okayAgentPort
    !insertmacro okayPortsDiffer $okayGRPCPort $okayMocrPort
    !insertmacro okayPortsDiffer $okayGRPCPort $okayLifePort
    !insertmacro okayPortsDiffer $okayGRPCPort $okayAgentPort
    !insertmacro okayPortsDiffer $okayMocrPort $okayLifePort
    !insertmacro okayPortsDiffer $okayMocrPort $okayAgentPort
    !insertmacro okayPortsDiffer $okayLifePort $okayAgentPort
    Return

    okayPortsBad:
      MessageBox MB_OK|MB_ICONEXCLAMATION "Ports must be numbers between 1 and 65535."
      Abort
  FunctionEnd

  !macro customInstall
    !insertmacro okayEnsurePortDefaults

    ${If} $okayInstallWebUI == "0"
      RMDir /r "$INSTDIR\resources\0kay\webui"
    ${EndIf}
    ${If} $okayInstallTUI == "0"
      Delete "$INSTDIR\resources\0kay\bin\0kay-tui.exe"
      Delete "$INSTDIR\resources\0kay\0kay.cmd"
    ${EndIf}
    ${If} $okayInstallLIFE == "0"
      Delete "$INSTDIR\resources\0kay\bin\0kay-life.exe"
      RMDir /r "$INSTDIR\resources\0kay\world"
      RMDir /r "$INSTDIR\resources\0kay\skills"
      RMDir /r "$INSTDIR\resources\0kay\models"
    ${EndIf}
    ${If} $okayInstallMocr == "0"
      Delete "$INSTDIR\resources\0kay\bin\mocr.exe"
    ${EndIf}
    ${If} $okayInstallAgent == "0"
      RMDir /r "$INSTDIR\resources\0kay\agent"
      RMDir /r "$INSTDIR\resources\0kay\mcp"
      RMDir /r "$INSTDIR\resources\0kay\proto"
    ${EndIf}

    FileOpen $9 "$INSTDIR\resources\0kay\runtime-env.json" w
    FileWrite $9 '{$\r$\n'
    FileWrite $9 '  "CORE_HTTP_PORT": "$okayHTTPPort",$\r$\n'
    FileWrite $9 '  "CORE_GRPC_PORT": "$okayGRPCPort",$\r$\n'
    FileWrite $9 '  "MOCR_GRPC_PORT": "$okayMocrPort",$\r$\n'
    FileWrite $9 '  "LIFE_GRPC_PORT": "$okayLifePort",$\r$\n'
    FileWrite $9 '  "AGENT_GRPC_PORT": "$okayAgentPort"$\r$\n'
    FileWrite $9 '}$\r$\n'
    FileClose $9

    ${If} $okayInstallPath != "0"
      !insertmacro okayPathAdd "$INSTDIR\resources\0kay\bin"
    ${EndIf}
  !macroend

  ; The installer's copies of the PATH helpers are expanded here, inside the
  ; `!ifndef BUILD_UNINSTALLER` block, because that is the only binary that contains
  ; `customInstall` and therefore the only one that can reference them. Expanding them
  ; outside the block made the uninstaller compile report "function not referenced", and
  ; this build treats warnings as errors.
  !insertmacro okayPathTakeEntryFunc ""
  !insertmacro okayPathHasFunc ""
!endif

; Editing the user PATH is a registry write, so it happens here instead of by handing a
; script to a shell.
;
; It used to be `nsExec::ExecToLog '... -ExecutionPolicy Bypass -File ...path.ps1'`, and
; that single line is the loudest thing in this installer to a heuristic engine: a setup
; program that spawns a shell with the execution policy switched off has the shape of a
; dropper whether or not it drops anything. Writing the key directly removes the
; subprocess, the flag, and the reason to flag it.
;
; `HKCU\Environment` holds the per-user PATH as a plain string, so this needs no plugin
; and no elevation.
!macro okayPathAdd Dir
  ReadRegStr $R1 HKCU "Environment" "Path"
  ${If} $R1 == ""
    WriteRegExpandStr HKCU "Environment" "Path" "${Dir}"
  ${Else}
    ; `StrContains` is case sensitive, and a Windows path is not: `C:\Program Files` and
    ; `c:\program files` are the same directory, so a substring test would append the
    ; entry a second time. `StrCmp` is case insensitive, which is why the test is a walk
    ; over the list rather than one comparison.
    Push $R1
    Push "${Dir}"
    ; This macro is only ever expanded by the installer: removal uses `okayPathRemove`,
    ; because the uninstaller is a separate binary where a bare `Call` is rejected. So the
    ; unprefixed function is the right one here, with no build-stage test.
    Call okayPathHas
    Pop $R2
    ${If} $R2 == "0"
      WriteRegExpandStr HKCU "Environment" "Path" "$R1;${Dir}"
    ${EndIf}
  ${EndIf}
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

; Removing an entry walks the semicolon list, which `StrContains` cannot do. The list is
; short and this runs once at uninstall, so the straightforward rebuild is fine.
!macro okayPathRemove Dir
  ReadRegStr $R1 HKCU "Environment" "Path"
  ${If} $R1 != ""
    Push $R1
    Push "${Dir}"
    !ifdef BUILD_UNINSTALLER
      Call un.okayPathDrop
    !else
      Call okayPathDrop
    !endif
    Pop $R2
    WriteRegExpandStr HKCU "Environment" "Path" "$R2"
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  ${EndIf}
!macroend

; The uninstaller's copies, and only those. A `un.` function compiled into the installer
; makes NSIS report "uninstaller script code found but WriteUninstaller never used", and
; this build treats warnings as errors. The uninstaller is a separate makensis run with
; BUILD_UNINSTALLER defined, so the guard is exact rather than a workaround.
!ifdef BUILD_UNINSTALLER
  !insertmacro okayPathTakeEntryFunc "un."
  !insertmacro okayPathDropFunc "un."
!endif


!macro customRemoveFiles
  !insertmacro okayPathRemove "$INSTDIR\resources\0kay\bin"
  ; The runtime is stopped before its files are removed; a service that does not exit
  ; promptly leaves its .exe mapped and the delete fails.
  nsExec::ExecToLog '"$INSTDIR\resources\0kay\bin\0kay.exe" down'
  Sleep 800

  ; Defining this macro replaces the stock removal in electron-builder's uninstaller -- it
  ; is an `!ifmacrodef`/`!else`, not an addition, so the template's own `RMDir /r $INSTDIR`
  ; no longer runs and this has to do it.
  ;
  ; `RMDir /r` on the install directory is one of the two things in this file that a
  ; heuristic engine dislikes, the other being the shell invocation that used to be here.
  ; It is kept because there is no alternative that removes an arbitrary tree, and it is
  ; now the only such call instead of one of several.
  ;
  ; The template's `un.atomicRMDir` path -- move aside when updating, restore on failure --
  ; cannot be used from here: those are uninstaller functions, and calling them from a macro
  ; that the installer also expands makes NSIS emit "uninstaller code found but
  ; WriteUninstaller never used", which this build treats as an error. The previous version
  ; of this macro had the same limitation, so nothing is lost relative to it.
  RMDir /r "$INSTDIR"
!macroend
