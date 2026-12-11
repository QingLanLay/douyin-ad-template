#if UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEngine;

/// <summary>所有有效复访 ID 都逐条提交默认就绪：模板导出前的强制门槛。</summary>
public static class FeedReturnReadinessValidation
{
    [Serializable] private sealed class Report
    {
        public bool passed, platformVerified;
        public string unityVersion, error;
        public string[] checks;
    }
    private static readonly BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    private static readonly List<string> checks = new List<string>();
    private static readonly List<string> sent = new List<string>();
    private static FeedRecommendationManager manager;
    private static FeedRecommendationConfig config;
    private static GameObject owner;
    private const string ManagerPath = "Assets/DouYinIconDemo/推荐流通用接入包/Assets/抖音/推荐流/Core/FeedRecommendationManager.cs";

    [MenuItem("抖音/推荐流/验证所有复访ID逐条默认就绪")]
    public static void Run() => ValidateAndSave();

    public static int ValidateAndSave()
    {
        if (EditorApplication.isPlayingOrWillChangePlaymode) throw new InvalidOperationException("请先退出播放；此检查使用隔离对象且不调用真实平台。");
        checks.Clear();
        string error = null;
        try { Validate(); }
        catch (Exception exception) { error = exception.ToString(); throw; }
        finally
        {
            Cleanup();
            string folder = Path.GetFullPath(Path.Combine(Application.dataPath, "../.artifacts/FeedReturnReadiness20261130"));
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "return-readiness-tests.json"), JsonUtility.ToJson(new Report {
                passed = error == null, platformVerified = false, unityVersion = Application.unityVersion,
                error = error, checks = checks.ToArray()
            }, true));
        }
        Debug.Log("[复访就绪强制检查] " + checks.Count + " 项通过，Editor模拟不代表平台成功。");
        return checks.Count;
    }
    private static void Require(bool valid, string message) { if (!valid) throw new InvalidOperationException(message); }
    private static string Key(int scene, string id) => scene + ":" + id;
    private static FeedContentConfig Entry(int scene, int number) => new FeedContentConfig {
        channel = FeedUserChannel.ReturnVisit, returnSceneId = scene,
        contentId = "CONTENT" + (19000000000L + scene * 100 + number), scheme = FeedExperienceScheme.TrialLevel, payload = "home"
    };
    private static List<FeedContentConfig> Nine()
    {
        var entries = new List<FeedContentConfig>();
        for (int scene = 1; scene <= 3; scene++) for (int number = 1; number <= 3; number++) entries.Add(Entry(scene, number));
        return entries;
    }
    private static void Set(object value, string name, object data) => value.GetType().GetField(name, Private).SetValue(value, data);
    private static bool Flag(string name) => (bool)typeof(FeedRecommendationManager).GetField(name, Private).GetValue(manager);
    private static void Cleanup()
    {
        if (owner != null) UnityEngine.Object.DestroyImmediate(owner);
        if (config != null) UnityEngine.Object.DestroyImmediate(config);
        owner = null; config = null; manager = null;
    }
    private static void Setup(List<FeedContentConfig> contents)
    {
        Cleanup(); sent.Clear();
        config = ScriptableObject.CreateInstance<FeedRecommendationConfig>();
        Set(config, "contents", contents); Set(config, "remoteConfigUrl", string.Empty);
        owner = new GameObject("FeedReturnReadinessValidation") { hideFlags = HideFlags.HideAndDontSave };
        manager = owner.AddComponent<FeedRecommendationManager>();
        Set(manager, "config", config);
        manager.ReturnStoreChanged += result => { if (result.state == "Sending") sent.Add(Key(result.scene, result.contentId)); };
    }
    private static void Execute()
    {
        var iterator = (IEnumerator)typeof(FeedRecommendationManager).GetMethod("RefreshReturnSceneReadyDataCoroutine", Private).Invoke(manager, null);
        var stack = new Stack<IEnumerator>(); stack.Push(iterator);
        int budget = 10000;
        while (stack.Count != 0 && --budget > 0)
        {
            var top = stack.Peek();
            if (!top.MoveNext()) { stack.Pop(); (top as IDisposable)?.Dispose(); }
            else if (top.Current is IEnumerator nested) stack.Push(nested);
            else Require(!(top.Current is AsyncOperation), "隔离用例不应访问网络或真实平台。");
        }
        Require(budget > 0, "复访协程未在有限步骤内结束。");
        Require(!Flag("returnScenesReadyRequestInProgress"), "上报完成后未释放进行中标志。");
    }
    private static void Expect(IEnumerable<FeedContentConfig> entries)
    {
        Require(sent.OrderBy(item => item).SequenceEqual(entries.Select(item => Key(item.returnSceneId, item.contentId.Trim())).OrderBy(item => item)), "有效复访 ID 未逐条提交，或出现额外条目。");
        Require(sent.Distinct().Count() == sent.Count, "相同 Scene+ContentID 重复提交。");
    }
    private static void Validate()
    {
        var nine = Nine();
        Setup(nine); Execute(); Expect(nine);
        Require(manager.ReturnStoreResults.Count == 9 && manager.ReturnStoreResults.All(item => item.state == "EditorSimulation"), "三个场景各三个 ID 未全部进入模拟提交。");
        Require(!Flag("returnScenesReadyReportedThisSession"), "Editor 模拟被错误标记为真实平台成功。");
        checks.Add("三个场景各3条：9个有效测试格式ID全部进入真实管理器协程的Store路径，模拟不算平台成功。");

        var duplicate = new List<FeedContentConfig>(nine) { nine[0], null, Entry(0,1), Entry(4,1),
            new FeedContentConfig { contentId = "CONTENT_ACQUIRE_ONLY", channel = FeedUserChannel.Acquisition, returnSceneId = 1 },
            new FeedContentConfig { contentId = " ", channel = FeedUserChannel.ReturnVisit, returnSceneId = 1 },
            new FeedContentConfig { contentId = " " + nine[0].contentId + " ", channel = FeedUserChannel.ReturnVisit, returnSceneId = 1 },
            new FeedContentConfig { contentId = "SIM_RETURN_ONLY", channel = FeedUserChannel.ReturnVisit, returnSceneId = 1 },
            new FeedContentConfig { contentId = "SIM_RETURN_ONLY", channel = FeedUserChannel.ReturnVisit, returnSceneId = 1 } };
        Setup(duplicate); Execute(); Expect(nine);
        Require(manager.ReturnStoreResults.Count(item => item.state == "SimulationSkipped") == 1, "SIM_ 配置没有去重跳过。");
        checks.Add("重复、空白、获客、非法场景过滤；占位只记录跳过，合法条目不丢失。");

        var oneScene = nine.Where(item => item.returnSceneId == 2).ToList();
        Setup(oneScene); Execute(); Expect(oneScene);
        Require(manager.ReturnStoreResults.All(item => item.scene == 2), "向未配置场景借用了其它 ID。");
        checks.Add("仅体力场景3条也全部提交，不为其它场景伪造ID。");

        var many = Enumerable.Range(1,100).Select(number => Entry(2,number)).ToList();
        Setup(many); Execute(); Expect(many);
        checks.Add("单场景100条全部提交，无按场景只取一条或固定9条上限。");

        Setup(nine);
        manager.ReturnStoreChanged += result => { if (result.state == "EditorSimulation" && result.contentId == nine[0].contentId) result.state = "Failed"; };
        Execute(); Expect(nine);
        Require(!Flag("returnScenesReadyReportedThisSession"), "单条失败被视为整批成功。");
        checks.Add("模拟首条失败仍处理后续8条，不能标记整批成功。");

        Setup(nine);
        manager.ReturnStoreChanged += result => { if (result.state == "EditorSimulation") result.state = "Succeeded"; };
        Execute(); Expect(nine);
        Require(Flag("returnScenesReadyReportedThisSession"), "模拟9/9成功后未记录整批完成。");
        sent.Clear(); Execute();
        Require(sent.Count == 0, "已成功条目被重复提交。");
        checks.Add("模拟9/9成功后才记录完成，已成功项不重发；注入状态不代表平台回包。");

        Setup(new List<FeedContentConfig> { duplicate[duplicate.Count-1] }); Execute();
        Require(sent.Count == 0 && !Flag("returnScenesReadyReportedThisSession"), "仅占位配置产生虚假成功。");
        checks.Add("仅占位不上报，不标记平台成功。");

        string source = File.ReadAllText(ManagerPath);
        Require(Regex.IsMatch(source, @"Scene\s*=\s*sceneId\s*,\s*Status\s*=\s*1\s*,\s*ContentID\s*=\s*contentId"), "实际SDK请求未固定为当前条目Status=1。");
        Require(source.Contains("LeftValue = \"timeStampMs\"") && source.Contains("Operator = \">=\"") && source.Contains("RightValue = readyTimestamp") && source.Contains("DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()"), "实际SDK请求未保持当前时间起默认就绪。");
        Require(!source.Contains("var sceneContentIds = new Dictionary<int, string>()"), "旧版按场景只保留首个ID逻辑重新进入模板。");
        checks.Add("默认就绪参数源码门槛：Status=1、当前时间戳、timeStampMs>=readyTimestamp；禁止旧字典逻辑。");
    }
}
#endif
