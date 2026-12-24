import com.microsoft.java.debug.core.JavaBreakpointLocation;
import com.microsoft.java.debug.core.adapter.*;
import com.microsoft.java.debug.core.protocol.Types.SourceBreakpoint;
import com.sun.jdi.*;
import com.microsoft.java.debug.core.IEvaluatableBreakpoint;
import java.net.URI;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CompletableFuture;

public final class Server implements ISourceLookUpProvider {
    private static String className(String path) {
        Path file = path.startsWith("file:") ? Path.of(URI.create(path)) : Path.of(path);
        return Path.of("/work").relativize(file).toString().replaceFirst("\\.java$", "").replace('/', '.');
    }

    public boolean supportsRealtimeBreakpointVerification() { return false; }

    public String[] getFullyQualifiedName(String path, int[] lines, int[] columns) {
        String[] names = new String[lines.length];
        Arrays.fill(names, className(path));
        return names;
    }

    public JavaBreakpointLocation[] getBreakpointLocations(String path, SourceBreakpoint[] points) {
        return Arrays.stream(points).map(point -> {
            var location = new JavaBreakpointLocation(point.line, point.column);
            location.setClassName(className(path));
            return location;
        }).toArray(JavaBreakpointLocation[]::new);
    }

    public String getSourceFileURI(String name, String path) {
        if (path == null) return null;
        Path file = Path.of("/work").resolve(path).normalize();
        return file.startsWith("/work") && file.toFile().isFile() ? file.toUri().toString() : null;
    }

    public String getSourceContents(String uri) { return null; }
    public List<MethodInvocation> findMethodInvocations(String uri, int line) { return List.of(); }

    public static void main(String[] args) {
        var providers = new ProviderContext();
        providers.registerProvider(IVirtualMachineManagerProvider.class,
            (IVirtualMachineManagerProvider) Bootstrap::virtualMachineManager);
        providers.registerProvider(ISourceLookUpProvider.class, new Server());
        providers.registerProvider(IHotCodeReplaceProvider.class, new IHotCodeReplaceProvider() {
            public void onClassRedefined(java.util.function.Consumer<List<String>> handler) {}
            public CompletableFuture<List<String>> redefineClasses() {
                return CompletableFuture.failedFuture(new UnsupportedOperationException());
            }
            public io.reactivex.Observable<HotCodeReplaceEvent> getEventHub() {
                return io.reactivex.Observable.empty();
            }
        });
        // The host reads watches via DAP scopes. Do not evaluate arbitrary Java code.
        providers.registerProvider(IEvaluationProvider.class, new IEvaluationProvider() {
            private CompletableFuture<Value> unsupported() {
                return CompletableFuture.failedFuture(new UnsupportedOperationException());
            }
            public boolean isInEvaluation(ThreadReference thread) { return false; }
            public void clearState(ThreadReference thread) {}
            public CompletableFuture<Value> evaluate(String s, ThreadReference t, int depth) {
                return unsupported();
            }
            public CompletableFuture<Value> evaluate(String s, ObjectReference o, ThreadReference t) {
                return unsupported();
            }
            public CompletableFuture<Value> evaluateForBreakpoint(IEvaluatableBreakpoint bp, ThreadReference t) {
                return unsupported();
            }
            public CompletableFuture<Value> invokeMethod(ObjectReference o, String method, String signature,
                    Value[] args, ThreadReference thread, boolean invokeSuper) {
                return unsupported();
            }
        });
        providers.registerProvider(ICompletionsProvider.class,
            (ICompletionsProvider) (frame, text, line, column) -> List.of());
        new ProtocolServer(System.in, System.out, providers).run();
    }
}
