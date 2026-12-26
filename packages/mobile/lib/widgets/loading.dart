import 'package:material_ui/material_ui.dart';

import '../api/dio_client.dart';

class Loading extends StatelessWidget {
  const Loading({super.key});

  @override
  Widget build(BuildContext context) => const Center(child: CircularProgressIndicator(semanticsLabel: 'Loading'));
}

/// Loads something when it appears, shows it, and loads it again on pull.
/// [builder] returns the children of a scrolling list.
class LoadedList<T> extends StatefulWidget {
  const LoadedList({super.key, required this.load, required this.builder});

  final Future<T> Function() load;
  final List<Widget> Function(T data) builder;

  @override
  State<LoadedList<T>> createState() => LoadedListState<T>();
}

class LoadedListState<T> extends State<LoadedList<T>> {
  late Future<T> _data = widget.load();

  Future<void> reload() async {
    final next = widget.load();
    // In braces: setState refuses a callback that returns a future.
    setState(() {
      _data = next;
    });
    try {
      await next;
    } catch (_) {
      // Shown by the builder below.
    }
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<T>(
        future: _data,
        builder: (context, snapshot) {
          if (!snapshot.hasData && !snapshot.hasError) return const Loading();
          final failed = snapshot.hasError && snapshot.connectionState == ConnectionState.done;
          return RefreshIndicator(
            onRefresh: reload,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.all(16),
              children: failed
                  ? [
                      const SizedBox(height: 96),
                      const Icon(Icons.cloud_off_outlined, size: 48),
                      const SizedBox(height: 12),
                      Text(errorMessage(snapshot.error!), textAlign: TextAlign.center),
                      const SizedBox(height: 16),
                      Center(child: OutlinedButton(onPressed: reload, child: const Text('Try again'))),
                    ]
                  : snapshot.hasData
                      ? widget.builder(snapshot.data as T)
                      : const [],
            ),
          );
        },
      );
}

/// A label with its value, for the detail dialogs.
class InfoRow extends StatelessWidget {
  const InfoRow(this.label, this.value, {super.key});

  final String label;
  final String? value;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, style: Theme.of(context).textTheme.bodySmall),
          Text(value == null || value!.isEmpty ? '—' : value!),
        ]),
      );
}

void showError(BuildContext context, Object error) {
  if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(errorMessage(error))));
}
