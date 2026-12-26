import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:geolocator/geolocator.dart';
import 'package:image_picker/image_picker.dart';

import '../api/dio_client.dart';
import '../api/officer_api.dart';
import '../models/district.dart';
import '../models/report.dart';
import '../widgets/loading.dart';

const _maxPhotoBytes = 5 * 1024 * 1024;

class NewReportScreen extends StatefulWidget {
  const NewReportScreen({super.key});

  @override
  State<NewReportScreen> createState() => _NewReportScreenState();
}

class _NewReportScreenState extends State<NewReportScreen> {
  final _form = GlobalKey<FormState>();
  final _title = TextEditingController();
  final _observation = TextEditingController();
  final _latitude = TextEditingController();
  final _longitude = TextEditingController();
  final _place = TextEditingController();
  late Future<List<District>> _districts = OfficerApi.me();
  String? _regionId;
  String? _category;
  String? _severity;
  XFile? _photo;
  bool _locating = false;
  bool _busy = false;

  /// Set once the server has the report. Only the photo can be missing then,
  /// and submitting again must not file the report a second time.
  String? _savedId;

  @override
  void dispose() {
    for (final c in [_title, _observation, _latitude, _longitude, _place]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _useGps() async {
    setState(() => _locating = true);
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        throw const ApiException('Turn on location in the phone settings');
      }
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
      if (permission == LocationPermission.denied || permission == LocationPermission.deniedForever) {
        throw const ApiException('Allow location for this app in the phone settings');
      }
      final here = await _position();
      if (!mounted) return;
      _latitude.text = here.latitude.toStringAsFixed(6);
      _longitude.text = here.longitude.toStringAsFixed(6);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  static Future<Position> _position() async {
    // Google's location service first, which is quicker. It fails when the
    // officer declines its "Location Accuracy" question; the phone's own GPS
    // needs no such consent.
    for (final gpsOnly in [false, true]) {
      try {
        return await Geolocator.getCurrentPosition(
          desiredAccuracy: LocationAccuracy.high,
          forceAndroidLocationManager: gpsOnly,
          timeLimit: const Duration(seconds: 25),
        );
      } catch (_) {
        // Next way, or the message below.
      }
    }
    throw const ApiException('No GPS position yet. Try again under the open sky, or type it.');
  }

  Future<void> _pickPhoto(ImageSource source) async {
    try {
      final photo = await ImagePicker().pickImage(source: source, imageQuality: 80, maxWidth: 1920, maxHeight: 1920);
      if (photo == null) return;
      if (await photo.length() > _maxPhotoBytes) throw const ApiException('The photo is larger than 5 MB');
      if (mounted) setState(() => _photo = photo);
    } on ApiException catch (e) {
      if (mounted) showError(context, e);
    } catch (_) {
      if (mounted) showError(context, const ApiException('Allow camera and photos for this app in the phone settings'));
    }
  }

  Future<void> _submit() async {
    if (_busy || (_savedId == null && !_form.currentState!.validate())) return;
    setState(() => _busy = true);
    try {
      _savedId ??= await OfficerApi.createReport(NewReport(
        regionId: _regionId!,
        category: _category!,
        title: _title.text.trim(),
        observation: _observation.text.trim(),
        severity: _severity!,
        observedAt: DateTime.now(),
        latitude: double.tryParse(_latitude.text.trim()),
        longitude: double.tryParse(_longitude.text.trim()),
        locationDescription: _place.text.trim().isEmpty ? null : _place.text.trim(),
      ));
      if (_photo != null) {
        try {
          await OfficerApi.uploadPhoto(_savedId!, _photo!.path);
        } on ApiException catch (e) {
          throw ApiException('Report $_savedId is saved, but the photo was not uploaded: ${e.message}');
        }
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Report submitted: $_savedId')));
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      showError(context, e);
    }
  }

  String? _coordinate(String? value, double limit, TextEditingController other) {
    final text = (value ?? '').trim();
    if (text.isEmpty) return other.text.trim().isEmpty ? null : 'Enter both';
    final number = double.tryParse(text);
    return number == null || number.abs() > limit ? 'Not valid' : null;
  }

  @override
  Widget build(BuildContext context) => PopScope(
        // Leaving after the report was saved still takes the officer to the list.
        canPop: _savedId == null,
        onPopInvokedWithResult: (popped, _) {
          if (!popped && !_busy) Navigator.of(context).pop(true);
        },
        child: Scaffold(
          appBar: AppBar(title: const Text('New Report')),
          body: FutureBuilder<List<District>>(
            future: _districts,
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) return const Loading();
              if (snapshot.hasError) {
                return Center(
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    Text(errorMessage(snapshot.error!)),
                    const SizedBox(height: 16),
                    OutlinedButton(onPressed: () => setState(() {
                        _districts = OfficerApi.me();
                      }), child: const Text('Try again')),
                  ]),
                );
              }
              final districts = snapshot.data!;
              if (districts.isEmpty) return const Center(child: Text('No district is assigned to your account.'));
              _regionId ??= districts.first.regionId;
              return _savedId == null ? _fields(districts) : _photoOnly();
            },
          ),
        ),
      );

  Widget _submitButton(String label) => FilledButton(
        onPressed: _busy ? null : _submit,
        child: Padding(padding: const EdgeInsets.all(12), child: Text(_busy ? 'Sending' : label)),
      );

  /// After the report was saved but its photo was not.
  Widget _photoOnly() => ListView(padding: const EdgeInsets.all(16), children: [
        Text('Report $_savedId is saved.', style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 8),
        const Text('Its photo was not uploaded.'),
        const SizedBox(height: 16),
        if (_photo != null) Image.file(File(_photo!.path), height: 220),
        const SizedBox(height: 16),
        _submitButton('Upload photo again'),
        TextButton(onPressed: _busy ? null : () => Navigator.of(context).pop(true), child: const Text('Continue without the photo')),
      ]);

  Widget _fields(List<District> districts) {
    const gap = SizedBox(height: 16);
    InputDecoration field(String label) => InputDecoration(labelText: label, border: const OutlineInputBorder(), alignLabelWithHint: true);
    List<DropdownMenuItem<String>> items(Map<String, String> options) =>
        [for (final o in options.entries) DropdownMenuItem(value: o.key, child: Text(o.value))];
    const number = TextInputType.numberWithOptions(decimal: true, signed: true);

    return Form(
      key: _form,
      child: ListView(padding: const EdgeInsets.all(16), children: [
        if (districts.length == 1)
          InputDecorator(decoration: field('District'), child: Text(districts.single.name))
        else
          DropdownButtonFormField<String>(
            initialValue: _regionId,
            isExpanded: true,
            decoration: field('District'),
            items: items({for (final d in districts) d.regionId: d.name}),
            onChanged: (v) => _regionId = v,
          ),
        gap,
        DropdownButtonFormField<String>(
          initialValue: _category,
          isExpanded: true,
          decoration: field('Category'),
          items: items(reportCategories),
          onChanged: (v) => _category = v,
          validator: (v) => v == null ? 'Choose a category' : null,
        ),
        gap,
        TextFormField(
          controller: _title,
          maxLength: 200,
          textCapitalization: TextCapitalization.sentences,
          decoration: field('Title'),
          validator: (v) => (v ?? '').trim().length < 3 ? 'At least 3 characters' : null,
        ),
        gap,
        TextFormField(
          controller: _observation,
          maxLength: 4000,
          minLines: 4,
          maxLines: 8,
          textCapitalization: TextCapitalization.sentences,
          decoration: field('Observations'),
          validator: (v) => (v ?? '').trim().length < 3 ? 'Describe what you saw' : null,
        ),
        gap,
        DropdownButtonFormField<String>(
          initialValue: _severity,
          isExpanded: true,
          decoration: field('Severity'),
          items: items(reportSeverities),
          onChanged: (v) => _severity = v,
          validator: (v) => v == null ? 'Choose a severity' : null,
        ),
        gap,
        OutlinedButton.icon(
          onPressed: _locating ? null : _useGps,
          icon: const Icon(Icons.my_location),
          label: Text(_locating ? 'Finding your position' : 'Use GPS'),
        ),
        const SizedBox(height: 8),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(child: TextFormField(controller: _latitude, keyboardType: number, decoration: field('Latitude'), validator: (v) => _coordinate(v, 90, _longitude))),
          const SizedBox(width: 12),
          Expanded(child: TextFormField(controller: _longitude, keyboardType: number, decoration: field('Longitude'), validator: (v) => _coordinate(v, 180, _latitude))),
        ]),
        gap,
        TextFormField(controller: _place, maxLength: 500, decoration: field('Village, road or landmark (optional)')),
        gap,
        Row(children: [
          Expanded(child: OutlinedButton.icon(onPressed: () => _pickPhoto(ImageSource.camera), icon: const Icon(Icons.photo_camera_outlined), label: const Text('Take Photo'))),
          const SizedBox(width: 12),
          Expanded(child: OutlinedButton.icon(onPressed: () => _pickPhoto(ImageSource.gallery), icon: const Icon(Icons.photo_library_outlined), label: const Text('Pick from Gallery', textAlign: TextAlign.center))),
        ]),
        if (_photo != null) ...[
          const SizedBox(height: 12),
          Image.file(File(_photo!.path), height: 220, semanticLabel: 'Chosen photo'),
          TextButton.icon(onPressed: () => setState(() => _photo = null), icon: const Icon(Icons.close), label: const Text('Remove photo')),
        ],
        const SizedBox(height: 24),
        _submitButton('Submit report'),
      ]),
    );
  }
}
