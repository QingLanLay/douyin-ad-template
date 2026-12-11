#if UNITY_EDITOR
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Player;
using UnityEngine;

/// <summary>用实际目标编辑器编译播放器脚本后导出，不生成小游戏发布包。</summary>
public static class BuildFeedViewportPackage
{
    [Serializable] private sealed class CompilationReport
    {
        public bool passed;
        public string unityVersion;
        public string[] assemblies;
    }
    public static void Run()
    {
        try
        {
            string output = Path.GetFullPath(Path.Combine(Application.dataPath,"../.artifacts/FeedViewport20261211"));
            string[] args = Environment.GetCommandLineArgs();
            for (int i = 0; i + 1 < args.Length; i++)
                if (args[i] == "-douyinPackageOutput") output = Path.Combine(Path.GetFullPath(args[i + 1]), "compilation-" + Application.unityVersion);
            Directory.CreateDirectory(output);
            var settings = new ScriptCompilationSettings {
                target = BuildTarget.WebGL, group = BuildTargetGroup.WebGL,
                options = ScriptCompilationOptions.DevelopmentBuild
            };
            var result = PlayerBuildInterface.CompilePlayerScripts(settings, Path.Combine(output,"WebGLScriptAssemblies"));
            if (result.assemblies == null || result.assemblies.Count == 0) throw new InvalidOperationException("WebGL播放器脚本编译未产生程序集。");
            File.WriteAllText(Path.Combine(output,"player-script-compilation.json"), JsonUtility.ToJson(new CompilationReport {
                passed=true, unityVersion=Application.unityVersion, assemblies=result.assemblies.ToArray()
            },true));
            ExportDouyinAdEnergyPackage.Export();
        }
        catch(Exception exception)
        {
            Debug.LogException(exception);
            if(Application.isBatchMode) EditorApplication.Exit(1);
            throw;
        }
    }
}
#endif
